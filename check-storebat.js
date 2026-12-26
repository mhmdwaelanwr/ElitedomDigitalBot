import { reseller, Issue } from './reseller.js'
try {
  const api = reseller(process.env.STOREBAT_API_KEY)
  if (!Number.isFinite(await api.balance())) throw Error()
  console.log('Wallet readable. Public products:',(await api.catalog()).length)
} catch(e) {
  console.error(e instanceof Issue ? e.message : 'StoreBat check failed')
  process.exitCode=1
}
