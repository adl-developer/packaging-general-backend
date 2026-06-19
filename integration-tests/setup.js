// Jest bootstrap. Referenced by jest.config.js `setupFiles`.
// Unit tests for the pure SMS module need no DB or global fixtures —
// this file exists so the runner can boot. Test env is loaded by
// loadEnv("test", ...) in jest.config.js.
module.exports = {}
