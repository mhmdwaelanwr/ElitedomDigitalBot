import { createHash } from 'node:crypto'

const base = 'https://storebat.sarl/api/reseller'
const caches = new Map()
export class Issue extends Error {
  constructor(message, retry=0, status=0) {
    super(message)
    this.retry = retry
    this.status = status
  }
}
export const unavailable = 'تعذر الاتصال بالمورد. حاول لاحقًا.'
function failure(status, code) {
  if ([401,403].includes(status)) return 'تعذر توثيق المورد. راجع مفتاح الخادم وصلاحياته.'
  if (/balance|funds/i.test(code) || status===402) return 'رصيد المورد غير كافٍ. تواصل مع الإدارة لشحن المحفظة.'
  if (/stock/i.test(code)) return 'المخزون غير كافٍ. قلل الكمية.'
  if ([400,422].includes(status)) return 'راجع المنتج والكمية ومعرّف التفعيل.'
  if (status===429) return 'تم بلوغ حد الطلبات. انتظر قبل المحاولة.'
  return unavailable
}

// Telegram and SQLite keep provider identifiers as decimal text. Never round an int64.
function decode(raw) {
  return JSON.parse(raw, (key,value,context)=>{
    if (['id','product_id'].includes(key)) {
      return typeof value==='number' && /^[1-9]\d*$/.test(context.source) ? context.source : null
    }
    return value
  })
}
export function reseller(key, http=fetch, now=Date.now) {
  if (!key?.trim()) throw new Issue('STOREBAT_API_KEY missing')
  const account = createHash('sha256').update(key).digest('hex')
  const slot = account+':en'
  if (!caches.has(slot)) caches.set(slot,{epoch:0,until:0,blocked:0})
  const cache = caches.get(slot)
  async function request(path, body, etag) {
    const headers = {'X-Reseller-Key':key,'Accept-Encoding':'gzip'}
    if (body) headers['Content-Type']='application/json'
    if (etag) headers['If-None-Match']=etag
    let response, raw
    try {
      response = await http(base+path,{method:body?'POST':'GET',headers,body,
        redirect:'error',signal:AbortSignal.timeout(14000)})
      raw = await response.text()
    } catch { throw new Issue(unavailable) }
    const {status} = response
    if (status===304 && etag) return {headers:response.headers}
    let data
    try { data=decode(raw) } catch { /* Unusable responses are never purchase receipts. */ }
    if (!response.ok || data?.success!==true) {
      const wait = response.headers.get('Retry-After')
      const retry = wait && /^\d+$/.test(wait) ? Number(wait) :
        Math.max(0,Math.ceil((Date.parse(wait)-now())/1000)) || 0
      throw new Issue(failure(status,data?.code),retry,status)
    }
    return {data,headers:response.headers}
  }
  function catalog() {
    if (now()<cache.blocked) return Promise.reject(new Issue(unavailable,Math.ceil((cache.blocked-now())/1000)))
    if (cache.until>now()) return Promise.resolve(cache.products)
    if (cache.flight) return cache.flight
    const epoch=cache.epoch
    cache.flight=request('/products?lang=en',undefined,cache.etag).then(({data,headers})=>{
      if (epoch!==cache.epoch) throw new Issue(unavailable)
      if (data) {
        if (!Array.isArray(data.products)) throw new Issue(unavailable)
        cache.products=data.products.filter(p=>p.id && !p.api_test &&
          ['stock','activation'].includes(p.delivery_type) && Number.isFinite(p.price_usd))
        cache.etag=headers.get('etag')
      }
      if (!cache.products) throw new Issue(unavailable)
      cache.until=headers.get('X-Catalog-Stale')?.toLowerCase()==='true'?0:now()+45000
      return cache.products
    }).catch(e=>{
      if ([429,503].includes(e.status)) cache.blocked=Math.max(cache.blocked,now()+(e.retry||45)*1000)
      throw e
    }).finally(()=>{ if(epoch===cache.epoch) cache.flight=null })
    return cache.flight
  }
  function refresh() {
    cache.epoch++
    cache.until=0
    cache.flight=null
    cache.etag=cache.products=undefined
    return catalog().catch(()=>{})
  }
  async function call(path,body) { return (await request(path,body)).data }
  async function quote(pid,qty,type) {
    if (!/^[1-9]\d*$/.test(pid) || !Number.isInteger(qty) || qty<1 || qty>10000) throw new Issue(failure(422))
    const {quote:q,wallet_balance}=await call('/quote','{"product_id":'+pid+',"quantity":'+qty+'}')
    if (!q || q.product_id!==pid || q.quantity!==qty || q.delivery_type!==type ||
        !Number.isFinite(q.total) || q.total<0 || !Number.isFinite(wallet_balance)) throw new Issue(unavailable)
    if (type==='stock' && (!Number.isInteger(q.stock) || q.stock<qty)) throw new Issue(failure(400,'stock'))
    if (wallet_balance<q.total) throw new Issue(failure(402))
    return q.total
  }
  return {account,catalog,refresh,quote,
    balance:async()=> (await call('/me')).wallet_balance,
    buy:body=>call('/orders',body),
    lookup:key=>call('/orders/lookup?idempotency_key='+encodeURIComponent(key)),
    order:id=>call('/orders/'+id),
    activate:(id,identifier)=>call('/orders/'+id+'/activation-identifier',JSON.stringify({activation_identifier:identifier}))}
}
