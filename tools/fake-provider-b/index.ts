// The fake second provider, loaded only by tests and `--fixtures
// --fake-providers` (a separate chunk the packaged app leaves out).
export { startFakeco, FAKECO_KEY, type FakecoServer } from './server'
export { FakecoProvider, FAKECO_ID, FAKECO_MODELS, fakecoPrices } from './provider'
