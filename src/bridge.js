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
  entry.streamCount = 0;
  entry.offlineTimer = null;
  return entry;
}
function ensure(entry) {
  if (!entry.taskQueue) initEntry(entry);
  if (typeof entry.streamCount !== 'number') entry.streamCount = 0;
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
  if (pending.stream) {
    // Old bridge client: it ignored task.stream and posted one buffered
    // result. Deliver it through the streaming handlers so old bridges keep
    // working (buffered, exactly as before) instead of hanging.
    if (pending.headSeen) return false;
    finishStream(entry, result.reqId, pending);
    const body = Buffer.from(result.bodyBase64 || '', 'base64');
    pending.handlers.onHead(result.status || 502, result.headers || {});
    Promise.resolve(body.length ? pending.handlers.onChunk(body) : true)
      .catch(function() { return false; })
      .then(function() { pending.handlers.onEnd(); });
    return true;
  }
  entry.pendingResults.delete(result.reqId);
  pending.resolve(result);
  return true;
}

// --- Streaming (SSE) pending requests -------------------------------------
// A streaming pending entry holds handlers that write straight to the
// visitor response. The bridge client sends NDJSON frames over one
// long-lived POST (see handleBridgeStream in server.js):
//   {"type":"head","status":200,"headers":{...}}
//   {"type":"chunk","dataBase64":"..."}        (repeated, as bytes arrive)
//   {"type":"end"}  |  {"type":"error","status":502,"message":"..."}
// There is no total-duration timeout, only an idle timeout reset per frame,
// so a minutes-long model reply survives as long as tokens keep arriving.
function finishStream(entry, reqId, pending) {
  if (entry.pendingResults.get(reqId) === pending) entry.pendingResults.delete(reqId);
  if (pending.timer) { clearTimeout(pending.timer); pending.timer = null; }
  pending.done = true;
}
function armIdleTimer(entry, reqId, pending) {
  if (pending.timer) clearTimeout(pending.timer);
  pending.timer = setTimeout(function() {
    if (pending.done) return;
    finishStream(entry, reqId, pending);
    pending.handlers.onFailure(504, 'Localhost bridge stream went idle (no data for ' +
      Math.round(pending.idleTimeoutMs / 1000) + 's)');
  }, pending.idleTimeoutMs);
  if (pending.timer.unref) pending.timer.unref();
}
function enqueueStream(entry, task, idleTimeoutMs, handlers) {
  ensure(entry);
  const pending = {
    stream: true,
    handlers: handlers,
    headSeen: false,
    done: false,
    timer: null,
    idleTimeoutMs: idleTimeoutMs
  };
  entry.pendingResults.set(task.reqId, pending);
  armIdleTimer(entry, task.reqId, pending);
  enqueue(entry, task);
  return function cancel() {
    if (pending.done) return;
    finishStream(entry, task.reqId, pending);
  };
}
function hasPendingStream(entry, reqId) {
  ensure(entry);
  const pending = entry.pendingResults.get(reqId);
  return Boolean(pending && pending.stream && !pending.done);
}
// Returns 'ok' (keep reading frames), 'done' (end/error frame handled),
// 'aborted' (visitor gone or byte cap hit), 'unknown', or 'invalid'.
async function streamFrame(entry, reqId, frame) {
  ensure(entry);
  touch(entry);
  const pending = entry.pendingResults.get(reqId);
  if (!pending || !pending.stream || pending.done) return 'unknown';
  if (!frame || typeof frame.type !== 'string') return 'invalid';
  if (frame.type === 'head') {
    if (pending.headSeen) return 'invalid';
    pending.headSeen = true;
    armIdleTimer(entry, reqId, pending);
    pending.handlers.onHead(frame.status || 502, frame.headers || {});
    return 'ok';
  }
  if (frame.type === 'chunk') {
    if (!pending.headSeen) return 'invalid';
    armIdleTimer(entry, reqId, pending);
    const buf = Buffer.from(String(frame.dataBase64 || ''), 'base64');
    if (!buf.length) return 'ok';
    const accepted = await pending.handlers.onChunk(buf);
    if (accepted === false) {
      finishStream(entry, reqId, pending);
      return 'aborted';
    }
    return pending.done ? 'aborted' : 'ok';
  }
  if (frame.type === 'end') {
    const hadHead = pending.headSeen;
    finishStream(entry, reqId, pending);
    if (hadHead) pending.handlers.onEnd();
    else pending.handlers.onFailure(502, 'Localhost bridge stream ended before any response');
    return 'done';
  }
  if (frame.type === 'error') {
    finishStream(entry, reqId, pending);
    const status = Number(frame.status);
    pending.handlers.onFailure(status >= 400 && status <= 599 ? status : 502,
      String(frame.message || 'Localhost bridge stream failed'));
    return 'done';
  }
  return 'invalid';
}
// Bridge stream connection closed without an end/error frame.
function streamDisconnected(entry, reqId) {
  ensure(entry);
  const pending = entry.pendingResults.get(reqId);
  if (!pending || !pending.stream || pending.done) return;
  finishStream(entry, reqId, pending);
  pending.handlers.onFailure(502, 'Localhost bridge stream disconnected');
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
  for (const pair of Array.from(entry.pendingResults.entries())) {
    if (pair[1].stream) {
      finishStream(entry, pair[0], pair[1]);
      pair[1].handlers.onFailure(502, message);
    } else {
      pair[1].reject(httpError(502, message));
    }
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
function bridgeConnectionEnded(entry) {
  if ((entry.pollCount || 0) > 0 || (entry.streamCount || 0) > 0) return;
  if (entry.offlineTimer) clearTimeout(entry.offlineTimer);
  entry.offlineTimer = setTimeout(function() {
    entry.offlineTimer = null;
    if ((entry.pollCount || 0) > 0 || (entry.streamCount || 0) > 0) return;
    entry.lastBridgeSeenMs = 0;
    failPending(entry, 'Bridge disconnected');
  }, 2000);
  if (entry.offlineTimer.unref) entry.offlineTimer.unref();
}
function pollEnded(entry) {
  ensure(entry);
  entry.pollCount = Math.max(0, (entry.pollCount || 0) - 1);
  bridgeConnectionEnded(entry);
}
function streamStarted(entry) {
  ensure(entry);
  touch(entry);
  entry.streamCount = (entry.streamCount || 0) + 1;
  if (entry.offlineTimer) { clearTimeout(entry.offlineTimer); entry.offlineTimer = null; }
}
function streamEnded(entry) {
  ensure(entry);
  entry.streamCount = Math.max(0, (entry.streamCount || 0) - 1);
  bridgeConnectionEnded(entry);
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
  pollEnded: pollEnded,
  enqueueStream: enqueueStream,
  hasPendingStream: hasPendingStream,
  streamFrame: streamFrame,
  streamDisconnected: streamDisconnected,
  streamStarted: streamStarted,
  streamEnded: streamEnded
};
