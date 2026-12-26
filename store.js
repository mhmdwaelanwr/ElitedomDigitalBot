import { supplierShop } from './supplier-shop.js'
import { DatabaseSync } from 'node:sqlite'

const button = (text, callback_data) => ({text, callback_data})
const home = [button('🏠 الرئيسية','home')]
const label = {pending:'قيد المراجعة', accepted:'قيد التجهيز', done:'تم التسليم', cancelled:'ملغي'}
const price = n => (n/100).toFixed(2)+' ج.م'
const summary = o => '#'+o.id+' · '+o.name+' · '+price(o.total)+' · '+label[o.status]

export function store(path, admin, live, supplier, clock) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY, name TEXT, cost INTEGER, active INTEGER DEFAULT 1);
    CREATE TABLE IF NOT EXISTS cart(uid INTEGER, pid INTEGER, qty INTEGER, PRIMARY KEY(uid,pid));
    CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, uid INTEGER, name TEXT, total INTEGER, qty INTEGER, status TEXT DEFAULT 'pending', created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE INDEX IF NOT EXISTS by_customer ON orders(uid,status);
    CREATE TABLE IF NOT EXISTS seen(id INTEGER PRIMARY KEY, stamp INTEGER DEFAULT (unixepoch()));
    CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY, body TEXT, tries INTEGER DEFAULT 0, due INTEGER DEFAULT 0);
  `)
  const q = sql => db.prepare(sql)
  const shop=supplier && supplierShop(db,supplier,admin,clock)
  function handle(update) {
    const cb = update.callback_query
    const m = cb?.message ?? update.message
    const uid = (cb ?? m)?.from?.id
    if (!uid || m?.chat?.type !== 'private' || m.chat.id !== uid) return
    const action = cb ? cb.data : m.text?.trim()
    if (!action) return
    const owner = String(uid) === admin
    const send = (chat_id,text,rows=[]) => {
      const body = {chat_id,text}
      if (rows.length) body.reply_markup = {inline_keyboard:rows}
      q('INSERT INTO outbox(body) VALUES(?)').run(JSON.stringify(body))
    }
    const reply = (text,rows=[]) => send(uid,text,[...rows,home])
    const menu = [[button('🛍 المنتجات','shop:0'),button('🛒 السلة','cart')],
      [button('📦 طلباتي','orders'),button('🎧 الدعم','help')]]
    if (shop) menu.unshift([button('🌐 منتجات StoreBat · USD','sb:shop:0')])
    if (owner && shop) menu.push([button('إدارة المورد','sb:admin:0')])
    if (owner) menu.push([button('⚙️ الإدارة','admin')])
    if (action === '/id') return reply('Telegram ID: '+uid)
    if (admin === '0') return reply('المتجر تحت التجهيز. لمعرفة رقم حسابك ابعت /id')
    if (shop && ((cb && action.startsWith('sb:')) || /^\/(buy|activate)\b/.test(action))) return shop.enqueue(uid,action)
    if (shop && action==='orders') shop.enqueue(uid,'sb:history:0')
    if (shop && owner && action==='/admin') shop.enqueue(uid,'sb:admin:0')
    if (action === 'help') return reply('اكتب /support وبعدها سؤالك. متبعتش كلمات سر أو بيانات دفع.')
    if (action.startsWith('/support ')) {
      if (action.length > 800) return reply('اختصر الرسالة لأقل من 790 حرف.')
      send(admin,'طلب دعم من '+uid+'\n'+action.slice(9)+'\n\n/reply '+uid+' ردك')
      return reply('استلمنا سؤالك.')
    }
    const match = action.match(/^\/reply (\d{1,16}) ([\s\S]{1,800})$/)
    if (owner && match && q('SELECT 1 FROM customers WHERE uid=?').get(match[1])) {
      send(match[1],'🎧 دعم Elitedom\n'+match[2])
      return reply('تم تسجيل الرد للإرسال.')
    }
    if (owner && ['admin','/admin'].includes(action)) {
      const open = q("SELECT * FROM orders WHERE status IN ('pending','accepted') ORDER BY id LIMIT 20").all()
      return reply('الإدارة · أقدم 20 طلب مفتوح\nإضافة منتج بالجنيه\n/add اسم المنتج | 150\nإيقاف المنتج رقم 3\n/hide 3',
        open.map(o=>[button('#'+o.id+' · '+price(o.total)+' · '+label[o.status],'manage:'+o.id)]))
    }
    if (owner && action.startsWith('/add ')) {
      const a = action.match(/^\/add ([^|\n]{1,45})\s*\|\s*(\d{1,6}(?:\.\d{1,2})?)$/)
      if (!a || !a[1].trim() || !Number(a[2])) return reply('مثال صحيح\n/add منتج | 125.50')
      const r = q('INSERT INTO products(name,cost) VALUES(?,?)').run(a[1].trim(),Math.round(Number(a[2])*100))
      return reply('تمت إضافة المنتج #'+r.lastInsertRowid)
    }
    if (owner && /^\/hide \d{1,9}$/.test(action)) {
      const id = Number(action.slice(6))
      q('DELETE FROM cart WHERE pid=?').run(id)
      return reply(q('UPDATE products SET active=0 WHERE id=? AND active=1').run(id).changes?'تم إيقاف المنتج':'المنتج غير متاح')
    }
    const [op,n] = action.split(':')
    const id = /^\d{1,10}$/.test(n) ? Number(n) : -1
    if (op==='shop' && id>=0) {
      const list = q('SELECT * FROM products WHERE active=1 ORDER BY id LIMIT 9 OFFSET ?').all(id)
      const rows = list.slice(0,8).map(p=>[button('#'+p.id+' '+p.name+' · '+price(p.cost),'plus:'+p.id)])
      if (shop) rows.unshift([button('🌐 منتجات StoreBat · USD','sb:shop:0')])
      if (list.length>8) rows.push([button('التالي','shop:'+(id+8))])
      return reply(list.length?'اضغط على المنتج لإضافته للسلة':'مفيش منتجات متاحة حاليًا.',rows)
    }
    const items = ()=>q('SELECT p.*, c.qty FROM cart c JOIN products p ON p.id=c.pid WHERE uid=? AND p.active=1 ORDER BY p.id').all(uid)
    const clear = ()=>q('DELETE FROM cart WHERE uid=?').run(uid)
    if (['cart','plus','minus','clear','checkout'].includes(op)) {
      if (op==='clear') clear()
      if (op==='plus') {
        if (!q('SELECT 1 FROM products WHERE id=? AND active=1').get(id)) return reply('المنتج غير متاح.')
        if (items().reduce((s,p)=>s+p.qty,0)>=10) return reply('الحد 10 قطع في الطلب.',[[button('السلة','cart')]])
        q('INSERT INTO cart VALUES(?,?,1) ON CONFLICT(uid,pid) DO UPDATE SET qty=qty+1').run(uid,id)
      }
      if (op==='minus') {
        q('UPDATE cart SET qty=qty-1 WHERE uid=? AND pid=?').run(uid,id)
        q('DELETE FROM cart WHERE uid=? AND qty=0').run(uid)
      }
      const rows = items()
      if (!rows.length) return reply('السلة فاضية.',[[button('المنتجات','shop:0')]])
      const total = rows.reduce((s,p)=>s+p.cost*p.qty,0)
      const key = rows.map(p=>p.id.toString(36)+'.'+p.qty).join(',')
      if (op==='checkout') {
        if (n!==key) return reply('السلة اتغيرت. راجعها قبل التأكيد.',[[button('السلة','cart')]])
        if (q("SELECT 1 FROM orders WHERE uid=? AND status IN ('pending','accepted')").get(uid)) return reply('عندك طلب مفتوح بالفعل.')
        const r = q('INSERT INTO orders(uid,name,total,qty) VALUES(?,?,?,?)').run(uid,rows.map(p=>p.name+' × '+p.qty).join('، '),total,rows.reduce((s,p)=>s+p.qty,0))
        clear()
        send(admin,'📦 طلب جديد #'+r.lastInsertRowid+' · '+price(total),[[button('مراجعة','manage:'+r.lastInsertRowid)]])
        return reply('تم تسجيل طلبك #'+r.lastInsertRowid+' للمراجعة. لم يتم خصم أي مبلغ.')
      }
      return reply('🛒 السلة · '+price(total)+'\n'+rows.map(p=>p.name+' × '+p.qty+' = '+price(p.cost*p.qty)).join('\n'),
        [...rows.map(p=>[button('− '+p.name,'minus:'+p.id),button('+','plus:'+p.id)]),
        [button('متابعة التسوق','shop:0'),button('تفريغ','clear')],[button('تأكيد طلب للمراجعة','checkout:'+key)]])
    }
    if (action==='orders') {
      const all = q('SELECT * FROM orders WHERE uid=? ORDER BY id DESC LIMIT 5').all(uid)
      return reply(all.map(summary).join('\n')||'لسه مفيش طلبات.',all.filter(o=>o.status==='pending').map(o=>[button('إلغاء #'+o.id,'cancel:'+o.id)]))
    }
    if (owner && op==='manage') {
      const o = q('SELECT * FROM orders WHERE id=?').get(id)
      if (!o || !['pending','accepted'].includes(o.status)) return reply('الطلب مغلق أو غير موجود.')
      return reply(summary(o)+'\n/reply '+o.uid+' رسالتك',[
        [o.status==='pending'?button('قبول','accept:'+id):button('تأكيد التسليم الفعلي','done:'+id)],
        [button('إلغاء','cancel:'+id)]])
    }
    if (['accept','done','cancel'].includes(op)) {
      const o = q('SELECT * FROM orders WHERE id=?').get(id)
      const next = {accept:'accepted',done:'done',cancel:'cancelled'}[op]
      if (!o || (!owner && !(op==='cancel' && o.uid===uid && o.status==='pending')) ||
          !({pending:['accept','cancel'],accepted:['done','cancel']}[o.status]||[]).includes(op)) return reply('الإجراء غير متاح.')
      q('UPDATE orders SET status=? WHERE id=?').run(next,id)
      send(o.uid,'طلب #'+id+' · '+label[next],[home])
      if (op==='done' && live) send(live,'✅ Elitedom Digital | LIVE\nتم تسليم طلب بنجاح 📦\nعدد القطع · '+o.qty)
      return send(admin,'طلب #'+id+' · '+label[next],[[button('الإدارة','admin')]])
    }
    send(uid,'أهلاً بيك في Elitedom Digital 👋\nاختار من القائمة',menu)
  }
  db.exec('CREATE TABLE IF NOT EXISTS customers(uid INTEGER PRIMARY KEY)')
  return {
    db,shop,
    process(u) {
      db.exec('BEGIN IMMEDIATE')
      try {
        q('DELETE FROM seen WHERE stamp < unixepoch()-172800').run()
        if (q('INSERT OR IGNORE INTO seen(id) VALUES(?)').run(u.update_id).changes) {
          if (u.message?.chat.type==='private') q('INSERT OR IGNORE INTO customers VALUES(?)').run(u.message.chat.id)
          handle(u)
        }
        db.exec('COMMIT')
      } catch(e) { db.exec('ROLLBACK'); throw e }
    }
  }
}
