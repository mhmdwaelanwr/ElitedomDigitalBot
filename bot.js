import { mkdirSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { store } from './store.js'

const { BOT_TOKEN, ADMIN_ID='', LIVE_CHANNEL='' } = process.env
if (!BOT_TOKEN || !/^\d{1,16}$/.test(ADMIN_ID)) throw Error('Set BOT_TOKEN and numeric ADMIN_ID')
if (LIVE_CHANNEL && LIVE_CHANNEL !== '@ElitedomLive') throw Error('Unexpected LIVE_CHANNEL')
process.umask(0o077)
mkdirSync('data',{recursive:true})
const app = store('data/shop.sqlite',ADMIN_ID,LIVE_CHANNEL)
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
      console.warn('Delivery failed',row.id,e.status||'network')
      if ([400,403].includes(e.status) || row.tries>=5) db.prepare('DELETE FROM outbox WHERE id=?').run(row.id)
      else db.prepare('UPDATE outbox SET tries=tries+1,due=unixepoch()+? WHERE id=?').run(e.retry||2**(row.tries+1),row.id)
    }
    await wait(100)
  }
}
async function run() {
  const me = await api('getMe')
  if (me.username.toLowerCase()!=='elitedomdigitalbot') throw Error('Wrong bot')
  if ((await api('getWebhookInfo')).url) throw Error('Webhook already configured')
  console.log('Polling @'+me.username)
  void deliver()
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
      console.warn('Polling interrupted',e.status||e.code||'network')
      await wait((e.retry||5)*1000)
    }
  }
}
run().catch(e=>{ console.error('Startup or polling failed',e.status||e.message); process.exit(1) })
