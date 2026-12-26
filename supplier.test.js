import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { store } from './store.js'
import { reseller } from './reseller.js'

const json=(value,headers)=>new Response(JSON.stringify({success:true,...value}),{headers})
const product={id:12,name:'Example',delivery_type:'stock',price_usd:3,stock:9}
const products=(p=product,h)=>json({products:[p,{...p,id:90,api_test:true}]},h)
const oid='9223372036854775807'
const receipt=(status='COMPLETED')=>new Response('{"success":true,"order":{"id":'+oid+',"status":"'+status+'","items":[{"account_data":"private-fixture"}]}}')

function fixture(t, options={}) {
  const dir=mkdtempSync(join(tmpdir(),'elitedom-'))
  let time=100, app, seq=0
  const calls=[]
  const key=randomUUID()
  const api=reseller(key,async (url,init)=>{
    assert.equal(init.redirect,'error')
    assert.equal(init.headers['X-Reseller-Key'],key)
    assert.equal(init.headers['Accept-Encoding'],'gzip')
    assert.ok(url.startsWith('https://storebat.sarl/api/reseller/'))
    const path=url.split('/reseller/')[1]
    calls.push({path,body:init.body})
    const p=options.p||product
    if (path==='products?lang=en') return products(p)
    if (path==='quote') {
      const {product_id,quantity}=JSON.parse(init.body)
      return json({quote:{product_id,quantity,total:options.price||3,stock:p.stock,delivery_type:p.delivery_type},wallet_balance:10})
    }
    if (path==='orders') return options.post?options.post():receipt()
    if (path.startsWith('orders/lookup?')) return options.lookup()
    if (path==='orders/'+oid) return receipt(options.status)
    if (path==='orders/'+oid+'/activation-identifier') return json({})
    throw Error('unexpected mock route')
  },()=>time*1000)
  function restart(){
    app?.db.close()
    app=store(join(dir,'shop.sqlite'),'1','@ElitedomLive',api,()=>time)
  }
  restart()
  t.after(()=>{app.db.close();rmSync(dir,{recursive:true,force:true})})
  const tick=()=>app.shop.tick()
  const click=(uid,data)=>{
    const message={chat:{id:uid,type:'private'},from:{id:uid},text:data}
    app.process({update_id:++seq,...(data.startsWith('/')?{message}:{callback_query:{from:{id:uid},message,data}})})
  }
  const row=()=>app.db.prepare('SELECT * FROM sb_orders').get()
  async function authorize(){
    click(2,'sb:quote:12:1');await tick()
    click(2,'sb:confirm:1');await tick()
    assert.equal(row().state,'approval')
    click(1,'sb:approve:1');await tick()
    assert.equal(row().state,'ready')
  }
  return {tick,click,calls,restart,row,authorize,advance:n=>time+=n,
    posts:()=>calls.filter(c=>c.path==='orders'),
    messages:()=>app.db.prepare('SELECT body FROM outbox').all().map(r=>JSON.parse(r.body)),
    deliver:fn=>app.shop.deliverPrivate(fn)}
}

test('real menu, quote, duplicate callbacks, exact body, int64, private fulfilment and history',async t=>{
  const f=fixture(t)
  f.click(2,'sb:shop:0');await f.tick()
  assert.equal(f.messages()[0].reply_markup.inline_keyboard.length,2)
  await f.authorize()
  f.click(2,'sb:confirm:1');f.click(1,'sb:approve:1')
  await Promise.all([f.tick(),f.tick(),f.tick()])
  await f.tick()
  assert.equal(f.posts().length,1)
  assert.equal(f.posts()[0].body,f.row().body)
  assert.equal(JSON.parse(f.row().body).idempotency_key,f.row().ikey)
  assert.equal(f.row().remote,oid)
  assert.equal(f.row().state,'COMPLETED')
  const sent=[]
  await Promise.all([f.deliver(b=>sent.push(b)),f.deliver(b=>sent.push(b))])
  assert.equal(sent.length,1)
  assert.equal(sent[0].chat_id,2)
  assert.match(sent[0].text,/private-fixture/)
  f.click(2,'orders');await f.tick()
  assert.match(f.messages().at(-1).text,/S1/)
  assert.doesNotMatch(JSON.stringify(f.messages()),/private-fixture/)
})
test('paid pending is never purchased again; restart resumes polling',async t=>{
  const opt={status:'PAID_PENDING_DELIVERY'}
  const f=fixture(t,opt)
  await f.authorize();await f.tick();await f.tick()
  assert.equal(f.row().state,opt.status)
  assert.equal(await f.deliver(()=>{}),false)
  f.restart();f.advance(7);opt.status='COMPLETED';await f.tick()
  assert.equal(f.row().state,'COMPLETED')
  assert.equal(f.posts().length,1)
})
test('timeout then lookup after restart; completed request may still be pending',async t=>{
  const f=fixture(t,{post:()=>{throw Error()},lookup:()=>json({results:[{request_status:'completed',order:{id:JSON.rawJSON(oid)}}]}),status:'PAID_PENDING_DELIVERY'})
  await f.authorize();await f.tick();f.restart();f.advance(8);await f.tick();await f.tick()
  assert.equal(f.row().state,'PAID_PENDING_DELIVERY')
  assert.ok(f.calls.some(c=>c.path==='orders/lookup?idempotency_key='+f.row().ikey))
  assert.equal(f.posts().length,1)
})
test('lookup 404 after unusable order id escalates without another charge',async t=>{
  const f=fixture(t,{post:()=>json({order:{id:'12'}}),lookup:()=>new Response('',{status:404})})
  await f.authorize();await f.tick()
  for(let i=0;i<9;i++){f.advance(400);await f.tick()}
  assert.equal(f.row().state,'review')
  assert.equal(f.posts().length,1)
})
test('429 respects Retry-After before reconciling failed_no_charge',async t=>{
  const f=fixture(t,{post:()=>new Response('',{status:429,headers:{'Retry-After':'60'}}),lookup:()=>json({results:[{request_status:'failed_no_charge'}]})})
  await f.authorize();await f.tick();f.advance(59);assert.equal(await f.tick(),false)
  f.advance(1);await f.tick()
  assert.equal(f.row().state,'failed_no_charge')
  assert.equal(f.posts().length,1)
})
test('activation endpoint only accepts the buyer',async t=>{
  const f=fixture(t,{p:{...product,delivery_type:'activation',stock:null},status:'AWAITING_ACTIVATION_INFO'})
  await f.authorize();await f.tick();await f.tick()
  f.click(3,'/activate S1 unauthorized');await f.tick()
  f.click(2,'/activate S1 buyer');await f.tick()
  assert.deepEqual(f.calls.filter(c=>c.path.endsWith('activation-identifier')).map(c=>JSON.parse(c.body)),[{activation_identifier:'buyer'}])
})
test('price change and forged admin approval cannot debit',async t=>{
  const opt={}
  const f=fixture(t,opt)
  f.click(2,'sb:quote:12:1');await f.tick();f.click(2,'sb:confirm:1');await f.tick()
  f.click(2,'sb:approve:1');await f.tick();assert.equal(f.row().state,'approval')
  f.click(1,'sb:approve:1');await f.tick();opt.price=4;await f.tick()
  assert.equal(f.row().state,'expired');assert.equal(f.posts().length,0)
})
test('catalogue coalescing, ETag, stale 304 and 503 limits',async()=>{
  let time=0,count=0
  const api=reseller(randomUUID(),async(_,init)=>{
    count++
    if(count===1)return products(product,{ETag:'abc'})
    assert.equal(init.headers['If-None-Match'],'abc')
    if(count===2)return new Response(null,{status:304,headers:{'X-Catalog-Stale':'true'}})
    return new Response('',{status:503,headers:{'Retry-After':'90'}})
  },()=>time)
  await Promise.all([api.catalog(),api.catalog()]);assert.equal(count,1)
  time=46000;assert.equal((await api.catalog()).length,1)
  await assert.rejects(api.catalog());time+=89000;await assert.rejects(api.catalog())
  assert.equal(count,3)
})
test('late catalogue cannot overwrite post-purchase stock',async()=>{
  let release
  const api=reseller(randomUUID(),()=>release?products({...product,stock:2}):new Promise(r=>release=r))
  const old=api.catalog()
  await api.refresh();release(products());await assert.rejects(old)
  assert.equal((await api.catalog())[0].stock,2)
})
test('503 and uncertain result do not trigger replay',async t=>{
  const f=fixture(t,{post:()=>new Response('',{status:503}),lookup:()=>json({results:[{request_status:'uncertain'}]})})
  await f.authorize();await f.tick();f.advance(40);await f.tick()
  f.restart();f.advance(40);await f.tick()
  assert.equal(f.row().state,'lookup')
  assert.equal(f.posts().length,1)
})
test('ambiguous private send remains for review, no automatic redelivery',async t=>{
  const f=fixture(t)
  await f.authorize();await f.tick();await f.tick()
  await f.deliver(()=>{throw Error('timeout')})
  f.restart()
  assert.equal(await f.deliver(()=>{}),false)
  assert.match(f.messages().at(-1).text,/يدويًا/)
  assert.doesNotMatch(JSON.stringify(f.messages()),/private-fixture/)
})
