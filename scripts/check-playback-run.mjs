import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

// Require an independently collected list as well as the actual runner exit.
const [suite, file, status, discoveredFile, logFile] = process.argv.slice(2);
const summary = { suite, exitCode: Number(status), passed: 0, failed: 0, skipped: 0, flaky: 0, discovered: 0, executed: 0 };
function requireCheck(ok, message) {
  if (!ok) throw new Error(message);
}
function matchCases(discovered, executed) {
  summary.discovered = discovered.length;
  summary.executed = executed.length;
  const expected = new Set(discovered);
  const actual = new Set(executed);
  requireCheck(expected.size > 0 && expected.size === discovered.length && actual.size === executed.length
    && actual.size === expected.size && [...expected].every(id => actual.has(id)),
  'Discovered and executed cases differ or contain duplicates');
}
function browserCases(report) {
  const cases = [];
  function visit(group) {
    for (const spec of group.specs ?? []) {
      requireCheck(typeof spec.id === 'string' && spec.id.length > 0, 'Missing browser case ID');
      for (const test of spec.tests) cases.push({ id: JSON.stringify([spec.id, test.projectName]), test });
    }
    for (const child of group.suites ?? []) visit(child);
  }
  report.suites.forEach(visit);
  return cases;
}
try {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const discovered = JSON.parse(readFileSync(discoveredFile, 'utf8'));
  if (suite === 'root') {
    summary.passed = report.numPassedTests;
    summary.failed = report.numFailedTests;
    summary.skipped = report.numPendingTests + report.numTodoTests;
    const required = ['playable-stream-recovery', 'release-followup-stream', 'config-parity']
      .map(name => resolve(`tests/${name}.test.ts`));
    const files = report.testResults.map(test => resolve(test.name));
    requireCheck(report.success === true && report.numFailedTestSuites === 0 && report.numPendingTestSuites === 0
      && report.numTotalTestSuites > 0 && report.numPassedTestSuites === report.numTotalTestSuites
      && !report.numUnhandledErrors && !report.unhandledErrors?.length
      && files.length === required.length && new Set(files).size === required.length
      && required.every(name => files.includes(name)) && report.numTotalTests === summary.passed,
    'Incomplete root playback suite or runner errors');
    const executed = report.testResults.flatMap(test => {
      requireCheck(test.status === 'passed' && !test.message && test.assertionResults.length > 0,
        'Root file failed to load or execute');
      return test.assertionResults.map(assertion => {
        requireCheck(assertion.status === 'passed' && assertion.failureMessages.length === 0,
          'Root assertion did not pass');
        return JSON.stringify([resolve(test.name), [...assertion.ancestorTitles.filter(Boolean), assertion.title].join(' > ')]);
      });
    });
    matchCases(discovered.map(test => JSON.stringify([resolve(test.file), test.name])), executed);
    requireCheck(executed.length === summary.passed, 'Root assertion count mismatch');
  } else {
    if (suite !== 'mock' && suite !== 'gateway') throw new Error('Unknown browser suite');
    const { expected, unexpected, skipped, flaky } = report.stats;
    Object.assign(summary, { passed: expected, failed: unexpected, skipped, flaky });
    const projects = new Set();
    const dir = suite === 'gateway' ? 'gateway' : 'specs';
    for (const source of [report, discovered]) {
      requireCheck(resolve(source.config.rootDir) === resolve('player/e2e', dir) && source.errors.length === 0,
        'Wrong browser suite or runner errors');
    }
    const executed = browserCases(report);
    matchCases(browserCases(discovered).map(entry => entry.id), executed.map(entry => entry.id));
    for (const { test } of executed) {
      requireCheck(['desktop-chromium', 'mobile-chromium'].includes(test.projectName)
        && test.expectedStatus === 'passed' && test.status === 'expected'
        && test.results.length === 1 && test.results[0].status === 'passed'
        && test.results[0].retry === 0 && test.results[0].errors.length === 0,
      'Browser case did not pass exactly once');
      if (test.results[0].attachments.some(attachment => attachment.name === 'screenshot'
        && attachment.contentType === 'image/png' && attachment.path && statSync(attachment.path).isFile()
        && readFileSync(attachment.path).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))) {
        projects.add(test.projectName);
      }
    }
    summary.screenshots = [...projects];
    requireCheck(executed.length === expected && projects.has('desktop-chromium') && projects.has('mobile-chromium'),
      'Browser count mismatch or missing desktop/mobile screenshots');
    const output = readFileSync(logFile, 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
    requireCheck(!/(?:^|\n)Internal error:/.test(output), 'Browser runner logged an internal error');
  }
  if (status !== '0' || !(summary.passed > 0) || summary.failed !== 0 || summary.skipped !== 0 || summary.flaky !== 0) {
    throw new Error('Playback checks did not all pass');
  }
} catch (error) {
  console.error(`[playback] ${error.message}`);
  process.exitCode = 1;
} finally {
  console.log(JSON.stringify(summary));
}
