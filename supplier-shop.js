import { randomUUID } from 'node:crypto'
import { Issue, unavailable } from './reseller.js'

const btn=(text,data)=>({text,callback_data:'sb:'+data})
const back=[{text:'🏠 الرئيسية',callback_data:'home'}]
const names={approval:'بانتظار تحصيل الإدارة',ready:'جارٍ التحقق',lookup:'جارٍ التحقق من الخصم',
  pending:'جارٍ متابعة المورد',PAID_PENDING_DELIVERY:'مدفوع بانتظار التسليم',
  AWAITING_ACTIVATION_INFO:'مطلوب معرّف التفعيل',AWAITING_ACTIVATION:'جارٍ التفعيل',
  COMPLETED:'تم التنفيذ',CANCELLED:'ألغاه المورد',failed_no_charge:'فشل دون خصم',
  review:'مراجعة يدوية — لا تكرر الدفع',expired:'انتهى العرض',declined:'مرفوض قبل الشراء'}
const open="('ready','lookup','pending','PAID_PENDING_DELIVERY','AWAITING_ACTIVATION','AWAITING_ACTIVATION_INFO')"
const note=e=>e instanceof Issue ? e.message+(e.retry?' انتظر '+e.retry+' ثانية.':'') : unavailable
const validId=id=>typeof id==='string' && /^[1-9]\d*$/.test(id)
const summary=r=>'S'+r.id+' · '+r.name+' × '+r.qty+' · $'+r.total+' USD · '+names[r.state]

export function supplierShop(db,api,admin,clock=()=>Math.floor(Date.now()/1000)) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sb_jobs(id INTEGER PRIMARY KEY, account TEXT, uid INTEGER, action TEXT);
    CREATE TABLE IF NOT EXISTS sb_quotes(id INTEGER PRIMARY KEY, account TEXT, uid INTEGER, pid TEXT, name TEXT,
      kind TEXT, qty INTEGER, total REAL, expires INTEGER, identifier TEXT);
    CREATE TABLE IF NOT EXISTS sb_orders(id INTEGER PRIMARY KEY REFERENCES sb_quotes,
      account TEXT, uid INTEGER, pid TEXT, name TEXT, kind TEXT, qty INTEGER, total REAL,
      body TEXT NOT NULL, ikey TEXT UNIQUE, remote TEXT, state TEXT, due INTEGER, tries INTEGER DEFAULT 0,
      UNIQUE(account,remote));
    CREATE INDEX IF NOT EXISTS sb_due ON sb_orders(account,due);
    CREATE TABLE IF NOT EXISTS sb_private(id INTEGER PRIMARY KEY, oid INTEGER, part INTEGER, uid INTEGER,
      content TEXT, status TEXT DEFAULT 'queued', UNIQUE(oid,part));
    CREATE TABLE IF NOT EXISTS sb_limits(account TEXT PRIMARY KEY, until INTEGER);
  `)
  const q=sql=>db.prepare(sql)
  const {account}=api
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {const result=fn(); db.exec('COMMIT'); return result}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  function send(uid,text,rows=[]) {
    q('INSERT INTO outbox(body) VALUES(?)').run(JSON.stringify({chat_id:uid,text,
      reply_markup:{inline_keyboard:[...rows,back]}}))
  }
  // An interrupted private send may already have reached Telegram.
  atomic(()=>{
    const interrupted=q("UPDATE sb_private SET status='review' WHERE status='sending' RETURNING oid").all()
    for (const {oid} of interrupted) send(admin,'راجع تسليم S'+oid+' يدويًا. لا تكرر الشراء.')
  })
  function enqueue(uid,action) {
    q('INSERT INTO sb_jobs(account,uid,action) VALUES(?,?,?)').run(account,uid,action)
  }
  const order=id=>q('SELECT * FROM sb_orders WHERE account=? AND id=?').get(account,id)
  function notify(r,extra='') {
    const msg=summary(r)+(extra?'\n'+extra:'')
    send(r.uid,msg)
    if (String(r.uid)!==admin && ['review','failed_no_charge','expired'].includes(r.state)) send(admin,msg)
  }
  function state(r,next,extra='',delay=7) {
    const repeats=next===r.state ? Math.min(5,r.tries+1) : 0
    q('UPDATE sb_orders SET state=?,due=?,tries=? WHERE id=?').run(next,clock()+Math.min(10,delay+repeats),repeats,r.id)
    if (next!==r.state || extra) notify({...r,state:next},extra)
  }
  function approval(r) {
    send(admin,summary(r)+'\nالعميل '+r.uid+' · وافق فقط بعد تحصيل المبلغ. سيُخصم من محفظة المورد.',
      [[btn('تأكيد التحصيل والشراء','approve:'+r.id),btn('رفض','reject:'+r.id)]])
  }
  function confirm(uid,id) {
    atomic(()=>{
      const d=q('SELECT * FROM sb_quotes WHERE id=? AND uid=? AND account=?').get(id,uid,account)
      if (!d || d.expires<clock()) return send(uid,'انتهى العرض. اطلب سعرًا جديدًا.')
      if (order(id)) return send(uid,summary(order(id)))
      const existing=q("SELECT * FROM sb_orders WHERE uid=? AND pid=? AND state IN "+open.replace(')',",'approval','review')")).get(uid,d.pid)
      if (existing) return send(uid,summary(existing))
      const key=randomUUID()
      const fields={quantity:d.qty,customer_reference:'S'+id+'-'+key,idempotency_key:key}
      if (d.identifier) fields.activation_identifier=d.identifier
      const body='{"product_id":'+d.pid+','+JSON.stringify(fields).slice(1)
      const next=String(uid)===admin?'ready':'approval'
      q(`INSERT INTO sb_orders(id,account,uid,pid,name,kind,qty,total,body,ikey,state,due)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,account,uid,d.pid,d.name,d.kind,d.qty,d.total,body,key,next,clock())
      if (next==='approval') approval(order(id))
      notify(order(id))
    })
  }
  async function offer(uid,pid,qty,identifier) {
    const p=(await api.catalog()).find(p=>p.id===pid)
    if (!p || !Number.isInteger(qty) || qty<1 || qty>10000) return send(uid,'اختيار غير متاح.')
    if (p.delivery_type==='stock' && !(p.stock>=qty)) return send(uid,'الكمية غير متاحة.')
    if (identifier && (p.delivery_type!=='activation'||identifier.length<2||identifier.length>500)) return send(uid,'راجع معرّف التفعيل.')
    const total=await api.quote(pid,qty,p.delivery_type)
    const id=q('INSERT INTO sb_quotes(account,uid,pid,name,kind,qty,total,expires,identifier) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(account,uid,pid,p.name.slice(0,90),p.delivery_type,qty,total,clock()+180,identifier||null).lastInsertRowid
    const activation=p.delivery_type==='activation' && !identifier?'\nلإضافة المعرّف قبل الشراء ابعت /buy '+pid+' '+qty+' المعرّف':''
    send(uid,p.name.slice(0,90)+' × '+qty+'\nالإجمالي '+total+' USD · صالح ٣ دقائق. السعر غير محجوز.'+activation+
      (String(uid)===admin?'\nالتأكيد يخصم من محفظة المورد.':'\nالتنفيذ بعد التحصيل وموافقة الإدارة.'),
      [[btn('تأكيد '+total+' USD','confirm:'+id)],[btn('−','quote:'+pid+':'+Math.max(1,qty-1)),btn('+','quote:'+pid+':'+(qty+1))]])
  }
  async function action(uid,text) {
    const owner=String(uid)===admin
    const [,op,arg,n]=text.split(':')
    const id=Number(arg)
    const buy=text.match(/^\/buy (\d+) (\d+)(?: (.+))?$/)
    if (buy) return offer(uid,buy[1],Number(buy[2]),buy[3])
    const activation=text.match(/^\/activate S?(\d+) (.{2,500})$/)
    if (activation) {
      const r=order(Number(activation[1]))
      if (r?.uid!==uid || r.kind!=='activation' || r.state!=='AWAITING_ACTIVATION_INFO') return send(uid,'التفعيل غير متاح لهذا الطلب.')
      if (!q("UPDATE sb_orders SET state='AWAITING_ACTIVATION',due=? WHERE id=? AND state='AWAITING_ACTIVATION_INFO'").run(clock()+20,r.id).changes) return
      try {
        await api.activate(r.remote,activation[2])
        send(uid,'تم إرسال المعرّف. تابع طلباتي.')
      } catch(e) {
        send(uid,'هنراجع حالة التفعيل عند المورد قبل إعادة المحاولة.')
        throw e
      }
      return
    }
    if (!text.startsWith('sb:')) return send(uid,'استخدم /buy رقم_المنتج الكمية أو /activate Sرقم_الطلب المعرّف')
    if (op==='shop') {
      const products=await api.catalog()
      const start=Number.isSafeInteger(id)&&id>=0?id:0
      const rows=products.slice(start,start+7).map(p=>[btn(p.name.slice(0,30)+' · $'+p.price_usd+' · '+(p.stock??'تفعيل'),'quote:'+p.id+':1')])
      if (start) rows.push([btn('السابق','shop:'+Math.max(0,start-7))])
      if (products.length>start+7) rows.push([btn('التالي','shop:'+(start+7))])
      return send(uid,rows.length?'StoreBat · السعر بالدولار والمخزون المتاح. اختار لعرض السعر النهائي.':'لا توجد منتجات متاحة.',rows)
    }
    if (op==='quote') return offer(uid,arg,Number(n))
    if (!Number.isSafeInteger(id)) return
    if (op==='confirm') return confirm(uid,id)
    if (op==='history') {
      const all=q('SELECT * FROM sb_orders WHERE uid=? ORDER BY id DESC LIMIT 6 OFFSET ?').all(uid,id)
      const rows=all.slice(0,5).map(r=>summary(r)+(r.state==='AWAITING_ACTIVATION_INFO'?'\n/activate S'+r.id+' المعرّف':''))
      return send(uid,rows.join('\n')||'لا توجد طلبات من المورد.',all.length>5?[[btn('الأقدم','history:'+(id+5))]]:[])
    }
    if (!owner) return
    if (op==='admin') {
      const waiting=q("SELECT * FROM sb_orders WHERE account=? AND state='approval' ORDER BY id LIMIT 5").all(account)
      send(uid,'طلبات المورد المعلقة · '+waiting.length,[[btn('رصيد المورد','balance:0')]])
      waiting.forEach(approval)
    }
    if (op==='balance') send(uid,'رصيد المورد '+await api.balance()+' USD')
    if (op==='approve'||op==='reject') {
      const r=order(id)
      if (r?.state==='approval' && q("UPDATE sb_orders SET state=?,due=? WHERE id=? AND state='approval'").run(op==='approve'?'ready':'declined',clock(),id).changes) {
        notify(order(id))
        send(admin,summary(order(id)))
      }
    }
  }

  function defer(r,e) {
    if (r.tries>=7) return state(r,'review','تعذر تأكيد حالة المورد. راجع السجل قبل أي إجراء.')
    const delay=Math.max(e?.retry||0,Math.min(300,7*2**r.tries))
    q('UPDATE sb_orders SET tries=tries+1,due=? WHERE id=?').run(clock()+delay,r.id)
  }
  function link(r,remote) {
    if (!validId(remote?.id)) return false
    if ((remote.idempotency_key && remote.idempotency_key!==r.ikey) ||
        (remote.customer_reference && remote.customer_reference!==JSON.parse(r.body).customer_reference)) return false
    q("UPDATE sb_orders SET remote=?,state='pending',due=?,tries=0 WHERE id=?").run(remote.id,clock(),r.id)
    void api.refresh()
    return true
  }
  async function advance(r) {
    if (r.state==='ready') {
      const total=await api.quote(r.pid,r.qty,r.kind)
      if (String(r.uid)===admin && q('SELECT expires FROM sb_quotes WHERE id=?').get(r.id).expires<clock())
        return state(r,'expired','اطلب عرض سعر جديدًا.')
      if (total!==r.total) return state(r,'expired','السعر اتغير. راجع الإجمالي وأكد من جديد.')
      // Commit the uncertain state before sending. A crash here only permits lookup.
      if (!q("UPDATE sb_orders SET state='lookup',due=? WHERE id=? AND state='ready'").run(clock()+30,r.id).changes) return
      r.state='lookup'
      try {
        const result=await api.buy(r.body)
        if (!link(r,result.order)) defer(r)
      } catch(e) {
        if (e.status!==429 && e.status!==503) void api.refresh()
        throw e
      }
      if (!order(r.id).remote) void api.refresh()
      return
    }
    if (!r.remote) {
      const {results}=await api.lookup(r.ikey)
      const hit=results?.length===1 && results[0]
      if (!hit || (hit.idempotency_key && hit.idempotency_key!==r.ikey) ||
          (hit.customer_reference && hit.customer_reference!==JSON.parse(r.body).customer_reference)) return defer(r)
      if (hit.request_status==='failed_no_charge' && !hit.order) return state(r,'failed_no_charge','يمكن بدء طلب جديد بإرادتك.')
      if (hit.request_status==='completed' && link(r,hit.order)) return
      return defer(r)
    }
    const {order:o}=await api.order(r.remote)
    if (o?.id!==r.remote || (o.delivery_type && o.delivery_type!==r.kind) ||
        (o.customer_reference && o.customer_reference!==JSON.parse(r.body).customer_reference) || (o.product_id && o.product_id!==r.pid) ||
        (o.quantity && o.quantity!==r.qty) || (o.idempotency_key && o.idempotency_key!==r.ikey)) return defer(r)
    if (o.status==='COMPLETED') {
      const parts=[]
      if (r.kind==='stock') {
        if (o.items?.length!==r.qty) return defer(r)
        for (const item of o.items) {
          if (typeof item.account_data!=='string'||!item.account_data.trim()) return defer(r)
          const chars=Array.from(item.account_data)
          for(let i=0;i<chars.length;i+=1900) parts.push(chars.slice(i,i+1900).join(''))
        }
      }
      return atomic(()=>{
        if (order(r.id).state==='COMPLETED') return
        parts.forEach((part,i)=>q('INSERT OR IGNORE INTO sb_private(oid,part,uid,content) VALUES(?,?,?,?)').run(r.id,i,r.uid,part))
        state(r,'COMPLETED')
      })
    }
    if (o.status==='CANCELLED') return state(r,'CANCELLED','راجع الإدارة بشأن التسوية.')
    if (o.status==='PAID_PENDING_DELIVERY') return state(r,o.status)
    if (r.kind==='activation' && ['AWAITING_ACTIVATION_INFO','AWAITING_ACTIVATION'].includes(o.status))
      return state(r,o.status,o.status==='AWAITING_ACTIVATION_INFO' && r.state!==o.status?'ابعت /activate S'+r.id+' المعرّف فقط بدون كلمة سر.':'')
    defer(r)
  }

  async function tick() {
    if (q('SELECT until FROM sb_limits WHERE account=?').get(account)?.until>clock()) return false
    const r=q('UPDATE sb_orders SET due=? WHERE id=(SELECT id FROM sb_orders WHERE account=? AND state IN '+open+' AND due<=? ORDER BY due LIMIT 1) RETURNING *')
      .get(clock()+60,account,clock())
    const job=!r && q('DELETE FROM sb_jobs WHERE id=(SELECT min(id) FROM sb_jobs WHERE account=?) RETURNING *').get(account)
    if (!r && !job) return false
    try {
      if (r) await advance(r)
      else await action(job.uid,job.action)
    } catch(e) {
      if (e.retry || [429,503].includes(e.status))
        q('INSERT OR REPLACE INTO sb_limits VALUES(?,?)').run(account,clock()+(e.retry||30))
      if (job) send(job.uid,note(e))
      else if (r.state==='ready' && e instanceof Issue && ![429,503].includes(e.status)) state(r,'expired',note(e))
      else {
        if (!r.tries) send(admin,'S'+r.id+' · '+note(e)+' لا تكرر الشراء.')
        defer(r,e)
      }
    }
    return true
  }

  // Telegram has no sendMessage idempotency key. Never retry uncertain private sends.
  async function deliverPrivate(sendMessage) {
    const row=q("UPDATE sb_private SET status='sending' WHERE id=(SELECT min(id) FROM sb_private WHERE status='queued') RETURNING *").get()
    if (!row) return false
    try {
      await sendMessage({chat_id:row.uid,text:'S'+row.oid+' · '+(row.part+1)+'\n'+row.content,
        protect_content:true,link_preview_options:{is_disabled:true}})
      q("UPDATE sb_private SET status='sent',content=NULL WHERE id=?").run(row.id)
    } catch {
      q("UPDATE sb_private SET status='review' WHERE id=?").run(row.id)
      send(admin,'راجع تسليم S'+row.oid+' يدويًا. لا تكرر الشراء.')
    }
    return true
  }
  return {enqueue,tick,deliverPrivate}
}
