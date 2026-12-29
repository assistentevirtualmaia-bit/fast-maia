/**
 * FAST MAIA temporary JMS relay for Google Apps Script.
 * Deploy this project as a web app, executing as the owner and accessible by
 * anyone. Only short-lived JMS codes are relayed; no order rows are stored.
 */
const FAST_MAIA_APP_ORIGIN = 'https://assistentevirtualmaia-bit.github.io';
const FAST_MAIA_SESSION_PREFIX = 'FAST_MAIA_RELAY_';
const FAST_MAIA_SESSION_TTL_MS = 10 * 60 * 1000;
const FAST_MAIA_MAX_ACTIVE_SESSIONS = 20;

function doGet(e) {
  const params = e && e.parameter || {};
  if (params.operation) return relayJsonp_(params);
  return HtmlService.createHtmlOutputFromFile('Relay')
    .setTitle('FAST MAIA · ponte temporária de códigos JMS')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function relayJsonp_(p) {
  const callback = String(p.callback || '');
  if (!/^__[A-Za-z0-9_$]{1,100}$/.test(callback)) throw new Error('Callback inválido.');
  const response = { source: 'fastmaia-apps-script-relay', nonce: String(p.nonce || ''), requestId: String(p.requestId || '') };
  try {
    const ticket = String(p.ticket || '');
    switch (String(p.operation || '')) {
      case 'create': response.result = relayCreateSession(); break;
      case 'join': response.result = relayJoinSession(ticket, String(p.role || '')); break;
      case 'scan': response.result = relayPushScan(ticket, String(p.code || '')); break;
      case 'pollScans': response.result = relayPollScans(ticket, p.after); break;
      case 'ack': response.result = relayAckScan(ticket, p.seq, String(p.found) === 'true'); break;
      case 'pollAcks': response.result = relayPollAcks(ticket, p.after); break;
      case 'close': response.result = relayCloseSession(ticket); break;
      default: throw new Error('Operação inválida.');
    }
  } catch (error) {
    response.error = String(error && error.message || error);
  }
  const data = JSON.stringify(response).replace(/[\u2028\u2029]/g, character => character === '\u2028' ? '\\u2028' : '\\u2029');
  return ContentService.createTextOutput(callback + '(' + data + ');').setMimeType(ContentService.MimeType.JAVASCRIPT);
}

function doPost(e) {
  const p = e && e.parameter || {};
  const response = { source: 'fastmaia-apps-script-relay', nonce: String(p.nonce || ''), requestId: String(p.requestId || '') };
  try {
    const ticket = String(p.ticket || '');
    switch (String(p.operation || '')) {
      case 'create': response.result = relayCreateSession(); break;
      case 'join': response.result = relayJoinSession(ticket, String(p.role || '')); break;
      case 'scan': response.result = relayPushScan(ticket, String(p.code || '')); break;
      case 'pollScans': response.result = relayPollScans(ticket, p.after); break;
      case 'ack': response.result = relayAckScan(ticket, p.seq, String(p.found) === 'true'); break;
      case 'pollAcks': response.result = relayPollAcks(ticket, p.after); break;
      case 'close': response.result = relayCloseSession(ticket); break;
      default: throw new Error('Operação inválida.');
    }
  } catch (error) {
    response.error = String(error && error.message || error);
  }
  return relayScriptReply_(response);
}

function relayScriptReply_(payload) {
  const data = JSON.stringify(payload).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return ContentService.createTextOutput('window.parent.postMessage(' + data + ', "*"); void 0;')
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

function relayCreateSession() {
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const all = properties.getProperties();
    let active = 0;
    Object.keys(all).filter(key => key.startsWith(FAST_MAIA_SESSION_PREFIX)).forEach(key => {
      try {
        const session = JSON.parse(all[key]);
        if (session.expiresAt > Date.now()) active += 1;
        else properties.deleteProperty(key);
      } catch (_) { properties.deleteProperty(key); }
    });
    if (active >= FAST_MAIA_MAX_ACTIVE_SESSIONS) throw new Error('Limite de sessões simultâneas atingido. Aguarde a expiração.');
    const ticket = Utilities.getUuid().replace(/-/g, '');
    const expiresAt = Date.now() + FAST_MAIA_SESSION_TTL_MS;
    properties.setProperty(FAST_MAIA_SESSION_PREFIX + ticket, JSON.stringify({
      expiresAt, desktop: false, phone: false, scanSeq: 0, ackSeq: 0, scans: [], acks: []
    }));
    return { ticket, expiresAt };
  } finally { lock.releaseLock(); }
}

function relayJoinSession(ticket, role) {
  if (!['desktop', 'phone'].includes(role)) throw new Error('Papel inválido.');
  return updateRelaySession_(ticket, session => {
    session[role] = true;
    return { ok: true, role, expiresAt: session.expiresAt };
  });
}

function relayPushScan(ticket, rawCode) {
  const code = String(rawCode || '').trim();
  if (!code || code.length > 80) throw new Error('Código inválido.');
  return updateRelaySession_(ticket, session => {
    if (!session.phone) throw new Error('O celular ainda não entrou na sessão.');
    session.scanSeq += 1;
    session.scans.push({ seq: session.scanSeq, code });
    return { ok: true, seq: session.scanSeq };
  });
}

function relayPollScans(ticket, after) {
  return updateRelaySession_(ticket, session => {
    if (!session.desktop) throw new Error('O computador ainda não entrou na sessão.');
    const cursor = Math.max(0, Number(after) || 0);
    session.scans = session.scans.filter(item => item.seq > cursor);
    return { items: session.scans.filter(item => item.seq > cursor), latest: session.scanSeq, phone: session.phone };
  });
}

function relayAckScan(ticket, seq, found) {
  return updateRelaySession_(ticket, session => {
    if (!session.desktop) throw new Error('O computador ainda não entrou na sessão.');
    session.ackSeq += 1;
    session.acks.push({ seq: session.ackSeq, scanSeq: Number(seq) || 0, found: !!found });
    return { ok: true };
  });
}

function relayPollAcks(ticket, after) {
  return updateRelaySession_(ticket, session => {
    const cursor = Math.max(0, Number(after) || 0);
    session.acks = session.acks.filter(item => item.seq > cursor);
    return { items: session.acks.filter(item => item.seq > cursor), latest: session.ackSeq };
  });
}

function relayCloseSession(ticket) {
  const key = relaySessionKey_(ticket);
  PropertiesService.getScriptProperties().deleteProperty(key);
  return { ok: true };
}

function updateRelaySession_(ticket, update) {
  const key = relaySessionKey_(ticket);
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const serialized = properties.getProperty(key);
    if (!serialized) throw new Error('Sessão não encontrada ou expirada. Gere outro QR.');
    const session = JSON.parse(serialized);
    if (session.expiresAt <= Date.now()) {
      properties.deleteProperty(key);
      throw new Error('Sessão expirada. Gere outro QR.');
    }
    const result = update(session);
    properties.setProperty(key, JSON.stringify(session));
    return result;
  } finally { lock.releaseLock(); }
}

function relaySessionKey_(ticket) {
  const value = String(ticket || '');
  if (!/^[a-f0-9]{32}$/i.test(value)) throw new Error('Código de sessão inválido.');
  return FAST_MAIA_SESSION_PREFIX + value;
}
