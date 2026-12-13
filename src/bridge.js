'use strict';
const crypto = require('crypto');
const config = require('./config');
const httpError = require('./validate').httpError;

function initEntry(entry) {
  entry.mode = entry.mode || 'public';
  entry.taskQueue = [];
  entry.pollWaiters = new Set();
  entry.pendingResults = new Map();
  entry.lastBridgeSeenMs = 0;
  entry.pollCount = 0;
  entry.offlineTimer = null;
  return entry;
}
function ensure(entry) {
  if (!entry.taskQueue) initEntry(entry);
  return entry;
}
function touch(entry) {
  ensure(entry);
  entry.lastBridgeSeenMs = Date.now();
}
function isOnline(entry) {
  ensure(entry);
  return entry.lastBridgeSeenMs > 0 && (Date.now() - entry.lastBridgeSeenMs) < config.bridgeOfflineAfterMs;
}
function wakeOne(entry) {
  for (const waiter of entry.pollWaiters) {
    entry.pollWaiters.delete(waiter);
    waiter();
    return;
  }
}
function enqueue(entry, task) {
  ensure(entry);
  touch(entry);
  entry.taskQueue.push(task);
  wakeOne(entry);
}
function waitForTask(entry, timeoutMs) {
  ensure(entry);
  touch(entry);
  if (entry.taskQueue.length) return Promise.resolve(entry.taskQueue.shift());
  return new Promise(function(resolve) {
    let done = false;
    const waiter = function() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(entry.taskQueue.length ? entry.taskQueue.shift() : null);
    };
    const timer = setTimeout(function() {
      if (done) return;
      done = true;
      entry.pollWaiters.delete(waiter);
      resolve(null);
    }, timeoutMs);
    if (timer.unref) timer.unref();
    entry.pollWaiters.add(waiter);
  });
}
function submitResult(entry, result) {
  ensure(entry);
  touch(entry);
  const pending = entry.pendingResults.get(result.reqId);
  if (!pending) return false;
  entry.pendingResults.delete(result.reqId);
  pending.resolve(result);
  return true;
}
function enqueueAndWait(entry, task, timeoutMs) {
  ensure(entry);
  return new Promise(function(resolve, reject) {
    const timer = setTimeout(function() {
      entry.pendingResults.delete(task.reqId);
      reject(httpError(504, 'Localhost bridge did not respond in time'));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    entry.pendingResults.set(task.reqId, {
      resolve: function(result) { clearTimeout(timer); resolve(result); },
      reject: function(err) { clearTimeout(timer); reject(err); }
    });
    enqueue(entry, task);
  });
}
function failPending(entry, message) {
  ensure(entry);
  for (const pair of entry.pendingResults.entries()) {
    pair[1].reject(httpError(502, message));
  }
  entry.pendingResults.clear();
  entry.taskQueue.length = 0;
  const waiters = Array.from(entry.pollWaiters);
  entry.pollWaiters.clear();
  for (const waiter of waiters) waiter();
}
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function tokenMatches(entry, token) {
  if (!token || !entry.bridgeTokenHash) return false;
  const a = Buffer.from(hashToken(token));
  const b = Buffer.from(entry.bridgeTokenHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function pollStarted(entry) {
  ensure(entry);
  touch(entry);
  entry.pollCount = (entry.pollCount || 0) + 1;
  if (entry.offlineTimer) { clearTimeout(entry.offlineTimer); entry.offlineTimer = null; }
}
function pollEnded(entry) {
  ensure(entry);
  entry.pollCount = Math.max(0, (entry.pollCount || 0) - 1);
  if (entry.pollCount > 0) return;
  if (entry.offlineTimer) clearTimeout(entry.offlineTimer);
  entry.offlineTimer = setTimeout(function() {
    entry.offlineTimer = null;
    if ((entry.pollCount || 0) > 0) return;
    entry.lastBridgeSeenMs = 0;
    failPending(entry, 'Bridge disconnected');
  }, 2000);
  if (entry.offlineTimer.unref) entry.offlineTimer.unref();
}
module.exports = {
  initEntry: initEntry,
  ensure: ensure,
  touch: touch,
  isOnline: isOnline,
  enqueue: enqueue,
  waitForTask: waitForTask,
  submitResult: submitResult,
  enqueueAndWait: enqueueAndWait,
  failPending: failPending,
  hashToken: hashToken,
  tokenMatches: tokenMatches,
  pollStarted: pollStarted,
  pollEnded: pollEnded
};
