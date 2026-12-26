import test from 'node:test'
import assert from 'node:assert/strict'
import {store} from './store.js'

function setup(t) {
  const app = store(':memory:','1','@ElitedomLive')
  t.after(()=>app.db.close())
  let seq=0
  function send(id,text,update_id=++seq) {
    const message={chat:{type:'private',id},from:{id},text}
    const data=text.startsWith('/') ? {message} : {callback_query:{message,from:{id},data:text}}
    app.process({update_id,...data})
  }
  const rows = table=>app.db.prepare('SELECT * FROM '+table).all()
  const messages = ()=>rows('outbox').map(r=>JSON.parse(r.body))
  send(1,'/add محرر | 19.95')
  return {send,rows,messages}
}

test('basket total, duplicate updates and delivery privacy',t=>{
  const {send,rows,messages}=setup(t)
  send(2,'plus:1',70);send(2,'plus:1',70)
  send(2,'plus:1')
  const action=messages().at(-1).reply_markup.inline_keyboard.at(-2)[0].callback_data
  send(2,action);send(2,action)
  assert.equal(rows('orders').length,1)
  assert.equal(rows('orders')[0].total,3990)
  send(1,'done:1')
  assert.equal(rows('orders')[0].status,'pending')
  send(1,'accept:1');send(1,'done:1');send(1,'done:1')
  const live=messages().filter(m=>m.chat_id==='@ElitedomLive')
  assert.equal(live.length,1)
  assert.doesNotMatch(live[0].text,/محرر|#1|39.90/)
})
test('customer cannot administer products or other orders',t=>{
  const {send,rows}=setup(t)
  send(3,'/add Fake | 3');send(3,'/hide 1')
  assert.equal(rows('products').length,1)
  send(2,'plus:1');send(2,'checkout:1.1')
  for(const op of ['accept','cancel','done']) send(3,op+':1')
  assert.equal(rows('orders')[0].status,'pending')
  send(2,'cancel:1')
  assert.equal(rows('orders')[0].status,'cancelled')
})
test('stale checkout and removed products',t=>{
  const {send,rows}=setup(t)
  send(2,'plus:1');send(2,'plus:1');send(2,'checkout:1.1')
  send(1,'/hide 1');send(2,'checkout:1.2')
  assert.equal(rows('orders').length,0)
  assert.equal(rows('cart').length,0)
})
test('support replies stay private',t=>{
  const {send,messages}=setup(t)
  send(2,'/support سؤال');send(3,'/reply 2 fake')
  assert.equal(messages().at(-1).chat_id,3)
  send(1,'/reply 2 حاضر')
  assert.equal(messages().at(-2).chat_id,'2')
})
