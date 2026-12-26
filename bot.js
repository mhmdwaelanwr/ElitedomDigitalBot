import { setDefaultResultOrder } from 'node:dns'
import { setDefaultAutoSelectFamily } from 'node:net'
setDefaultResultOrder('ipv4first')
setDefaultAutoSelectFamily(false)
import { mkdirSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { reseller } from './reseller.js'
import { store } from './store.js'

const { BOT_TOKEN, ADMIN_ID='', LIVE_CHANNEL='' } = process.env
if (!BOT_TOKEN || !/^\d{1,16}$/.test(ADMIN_ID)) throw Error('Set BOT_TOKEN and numeric ADMIN_ID')
if (LIVE_CHANNEL && LIVE_CHANNEL !== '@ElitedomLive') throw Error('Unexpected LIVE_CHANNEL')
process.umask(0o077)
mkdirSync('data',{recursive:true})
const app = store('data/shop.sqlite',ADMIN_ID,LIVE_CHANNEL,process.env.STOREBAT_API_KEY && ADMIN_ID!=='0' ? reseller(process.env.STOREBAT_API_KEY):null)
const db = app.db
async function api(method,body={}) {
  const response = await fetch('https://api.telegram.org/bot'+BOT_TOKEN+'/'+method,{
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body), signal:AbortSignal.timeout(35000)
  })
  const result = await response.json()
  if (!result.ok) throw Object.assign(Error(method),{status:result.error_code,retry:result.parameters?.retry_after})
  return result.result
}
async function deliver() {
  for (;;) {
    const row = db.prepare('SELECT * FROM outbox WHERE due<=unixepoch() ORDER BY id LIMIT 1').get()
    if (!row) { await wait(350); continue }
    try {
      await api('sendMessage',JSON.parse(row.body))
      db.prepare('DELETE FROM outbox WHERE id=?').run(row.id)
    } catch(e) {
      console.warn('Delivery failed',row.id,reason(e))
      if ([400,403].includes(e.status) || row.tries>=5) db.prepare('DELETE FROM outbox WHERE id=?').run(row.id)
      else db.prepare('UPDATE outbox SET tries=tries+1,due=unixepoch()+? WHERE id=?').run(e.retry||2**(row.tries+1),row.id)
    }
    await wait(100)
  }
}
function reason(e) {
  return e.status || e.cause?.code || e.code || 'network'
}

async function startup(method) {
  for (let delay = 2; ; delay = Math.min(30, delay * 2)) {
    try {
      return await api(method)
    } catch (e) {
      if (e.status && e.status < 500 && ![408,429].includes(e.status)) throw e
      const seconds = e.retry || delay
      console.warn(method, reason(e), 'retry in', seconds, 'seconds')
      await wait(seconds * 1000)
    }
  }
}
async function work(task) {
  for (;;) {
    try { await wait(await task()?150:500) }
    catch { console.warn('Supplier worker interrupted'); await wait(5000) }
  }
}
async function run() {
  const me = await startup('getMe')
  if (me.username.toLowerCase()!=='elitedomdigitalbot') throw Error('Wrong bot')
  if ((await startup('getWebhookInfo')).url) throw Error('Webhook already configured')
  console.log('Polling @'+me.username)
  void deliver()
  if (app.shop) {
    void work(app.shop.tick)
    void work(()=>app.shop.deliverPrivate(body=>api('sendMessage',body)))
  }
  let offset
  for (;;) {
    try {
      const updates = await api('getUpdates',{offset,timeout:20,allowed_updates:['message','callback_query']})
      for (const update of updates) {
        app.process(update)
        if (update.callback_query) void api('answerCallbackQuery',{callback_query_id:update.callback_query.id}).catch(()=>{})
        offset = update.update_id+1
      }
    } catch(e) {
      if ([401,409].includes(e.status)) throw e
      console.warn('Polling interrupted',reason(e))
      await wait((e.retry||5)*1000)
    }
  }
}
run().catch(e=>{ console.error('Startup or polling failed',e.status||e.message); process.exit(1) })
