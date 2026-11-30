// This test run's id (the Vitest process's pid; passed to the test workers
// in STUDIO_TEST_RUN by vitest.config.ts). Every temp folder the tests make
// in %TEMP% starts with TEST_TEMP_PREFIX, so the checks after a run
// (temp-global-setup.ts, browser-global-setup.ts) count only this run's
// folders, never those of another test run on this PC at the same time.

export const TEST_RUN_ID = process.env.STUDIO_TEST_RUN || String(process.pid)
export const TEST_TEMP_PREFIX = `studio-test-${TEST_RUN_ID}-`
