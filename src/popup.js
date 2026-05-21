const FEISHU_API_BASE = 'https://open.feishu.cn/open-apis';
const DEFAULT_BASE_URL = '';
const FIELD_CONFIG = {
  promptField: 'prompt',
  viewField: '视图',
  sourceField: '来源'
};

const setupSection = document.querySelector('#setup');
const mainSection = document.querySelector('#main');
const saveTweetButton = document.querySelector('#save');
const resetButton = document.querySelector('#reset');
const saveSetupButton = document.querySelector('#saveSetup');
const statusEl = document.querySelector('#status');
const versionEl = document.querySelector('#version');

const inputs = {
  feishuBaseUrl: document.querySelector('#feishuBaseUrl'),
  feishuAppId: document.querySelector('#feishuAppId'),
  feishuAppSecret: document.querySelector('#feishuAppSecret')
};

let tokenCache = null;

window.addEventListener('error', (event) => setStatus(`插件脚本错误：${event.message}`, 'error'));
window.addEventListener('unhandledrejection', (event) => setStatus(`插件异步错误：${event.reason?.message || event.reason}`, 'error'));

versionEl.textContent = `v${chrome.runtime.getManifest().version}`;

function setStatus(message, type = '') {
  statusEl.textContent = message;
  statusEl.className = type;
}

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

function storageSet(values) {
  return new Promise((resolve) => chrome.storage.local.set(values, resolve));
}

function storageRemove(keys) {
  return new Promise((resolve) => chrome.storage.local.remove(keys, resolve));
}

function showSetup(show) {
  setupSection.classList.toggle('hidden', !show);
  mainSection.classList.toggle('hidden', show);
}

function parseFeishuBaseUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('飞书多维表地址无效，请粘贴完整的 https://my.feishu.cn/wiki/... 或 /base/... 地址');
  }

  const tokenMatch = url.pathname.match(/\/(wiki|base)\/([^/?#]+)/);
  if (!tokenMatch) throw new Error('飞书多维表地址无效，未识别到 wiki/base token');

  const [, tokenType, baseToken] = tokenMatch;
  const tableId = url.searchParams.get('table') || '';
  const viewId = url.searchParams.get('view') || '';
  if (!tableId) throw new Error('飞书多维表地址缺少 table 参数，请从具体多维表视图复制完整地址');

  return { tokenType, baseToken, tableId, viewId };
}

function explainFeishuError(rawMessage) {
  const message = String(rawMessage || '');
  const scopeMatch = message.match(/required:\s*\[([^\]]+)\]|权限：\[([^\]]+)\]|q=([^&\s]+)/i);
  if (message.includes('Access denied') && scopeMatch) {
    const missingScope = decodeURIComponent(scopeMatch[1] || scopeMatch[2] || scopeMatch[3] || '未知权限');
    return [
      `飞书应用缺少权限：${missingScope}`,
      '请在飞书开放平台为当前 App 开通并发布权限后重试：',
      '- base:record:create：创建多维表记录',
      '- base:record:update：把图片附件写入“视图”字段',
      '- drive:drive 或 media 上传相关权限：上传图片附件',
      '- base:field:read：建议开通，用于字段校验'
    ].join('\n');
  }
  if (/you do(?:n'?t| not) have permission|permission denied|no permission/i.test(message)) {
    return [
      '应用身份没有访问这个多维表的权限。',
      '请检查：',
      '1. 飞书 App ID / App Secret 是否填写正确；App Secret 不是 App ID。',
      '2. 当前飞书应用是否已被添加为这个多维表的协作者，且至少有可编辑权限。',
      '3. 飞书开放平台权限开通后是否已经发布应用版本并重新授权。'
    ].join('\n');
  }
  return message;
}

async function parseFeishuResponse(response, requestUrl = '') {
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : { code: 0, data: null };
  } catch (error) {
    if (response.ok) return { code: 0, data: null, raw: text };
    const status = `${response.status || ''} ${response.statusText || ''}`.trim();
    const target = requestUrl ? ` ${requestUrl}` : '';
    throw new Error(`Feishu API 调用失败：HTTP ${status}${target}：${text || error.message || String(error)}`);
  }
  if (!response.ok || body.code !== 0) {
    const message = body.msg || body.message || JSON.stringify(body);
    const status = response.ok ? '' : `HTTP ${response.status || ''} ${response.statusText || ''}`.trim();
    const target = requestUrl ? ` ${requestUrl}` : '';
    throw new Error(`Feishu API 调用失败：${status}${target}：${explainFeishuError(message)}`);
  }
  return body;
}

async function getTenantAccessToken(config, { forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && tokenCache && tokenCache.appId === config.feishuAppId && tokenCache.expiresAt > now + 60_000) {
    return tokenCache.token;
  }

  const response = await fetch(`${FEISHU_API_BASE}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      app_id: config.feishuAppId,
      app_secret: config.feishuAppSecret
    })
  });
  const body = await parseFeishuResponse(response);
  tokenCache = {
    appId: config.feishuAppId,
    token: body.tenant_access_token,
    expiresAt: now + (body.expire || 7200) * 1000
  };
  return tokenCache.token;
}

async function feishuRequest(config, path, options = {}) {
  const token = await getTenantAccessToken(config);
  const isFormData = options.body instanceof FormData;
  const response = await fetch(`${FEISHU_API_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(isFormData ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      ...(options.headers || {})
    }
  });
  return parseFeishuResponse(response, `${FEISHU_API_BASE}${path}`);
}

async function resolveWikiBaseToken(config, parsed) {
  if (parsed.tokenType !== 'wiki') return parsed.baseToken;

  const body = await feishuRequest(config, `/wiki/v2/spaces/get_node?token=${encodeURIComponent(parsed.baseToken)}&obj_type=wiki`, {
    method: 'GET'
  });
  const node = body.data?.node;
  if (node?.obj_type !== 'bitable' || !node.obj_token) {
    throw new Error('这个 Wiki 节点不是多维表，或无法解析真实多维表 token。请复制多维表本体 base 链接后重新配置。');
  }
  return node.obj_token;
}

function pickRecord(body, action) {
  const record = body.data?.record || body.data?.records?.[0] || body.data;
  const recordId = record?.record_id || record?.recordId || record?.id || body.data?.record_id_list?.[0];
  if (!recordId || typeof recordId !== 'string') {
    throw new Error(`飞书${action}成功但未返回有效 record_id：${JSON.stringify(body.data || body)}`);
  }
  return { ...record, record_id: recordId };
}

function buildRecordFields(payload, attachments = []) {
  const fields = {
    [FIELD_CONFIG.promptField]: payload.prompt || '',
    [FIELD_CONFIG.sourceField]: payload.source
      ? { text: payload.source, link: payload.source }
      : ''
  };

  if (attachments.length > 0) fields[FIELD_CONFIG.viewField] = attachments;
  return fields;
}

async function createRecord(config, fields) {
  const body = await feishuRequest(config, `/bitable/v1/apps/${config.baseToken}/tables/${config.tableId}/records`, {
    method: 'POST',
    body: JSON.stringify({ fields })
  });
  return pickRecord(body, '创建记录');
}

async function updateRecord(config, recordId, fields) {
  if (!recordId || typeof recordId !== 'string') throw new Error('缺少有效的飞书 record_id，无法写入附件字段');
  return feishuRequest(config, `/bitable/v1/apps/${config.baseToken}/tables/${config.tableId}/records/${recordId}`, {
    method: 'PUT',
    body: JSON.stringify({ fields })
  });
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function uploadBitableFile(config, file) {
  const buffer = base64ToArrayBuffer(file.dataBase64);
  const form = new FormData();
  form.append('file_name', file.name);
  form.append('parent_type', 'bitable_image');
  form.append('parent_node', config.baseToken);
  form.append('size', String(buffer.byteLength));
  form.append('file', new Blob([buffer], { type: file.contentType || 'image/jpeg' }), file.name);

  const body = await feishuRequest(config, '/drive/v1/medias/upload_all', {
    method: 'POST',
    body: form
  });
  const fileToken = body.data?.file_token || body.data?.file?.file_token;
  if (!fileToken) throw new Error(`飞书上传图片成功但未返回 file_token：${JSON.stringify(body.data || body)}`);
  return { file_token: fileToken, name: file.name };
}

async function loadSavedConfig() {
  const saved = await storageGet([
    'configured',
    'feishuBaseUrl',
    'feishuAppId',
    'feishuAppSecret',
    'baseToken',
    'tableId',
    'viewId'
  ]);
  return saved;
}

async function loadInitialState() {
  const saved = await loadSavedConfig();
  const configured = Boolean(saved.configured && saved.feishuAppId && saved.feishuAppSecret && saved.baseToken && saved.tableId);

  inputs.feishuBaseUrl.value = configured ? saved.feishuBaseUrl : DEFAULT_BASE_URL;
  inputs.feishuAppId.value = configured ? saved.feishuAppId : '';
  inputs.feishuAppSecret.value = configured ? saved.feishuAppSecret : '';

  showSetup(!configured);
  setStatus(configured ? '已完成配置，可以保存当前贴文。' : '请先完成首次配置。', configured ? 'success' : '');
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('未找到当前标签页');
  return tab;
}

function sendMessage(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(response);
    });
  });
}

function imageFileName(url, index) {
  const parsed = new URL(url);
  const format = parsed.searchParams.get('format') || 'jpg';
  return `x-image-${Date.now()}-${index + 1}.${format.replace(/[^a-z0-9]/gi, '')}`;
}

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function compressImageBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  const maxSide = 900;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.72));
}

async function fetchImageFile(url, index) {
  let response;
  try {
    response = await fetch(url, {
      cache: 'force-cache',
      headers: { Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' }
    });
  } catch (error) {
    throw new Error(`插件读取图片失败：${error.message || String(error)}\n${url}`);
  }
  if (!response.ok) throw new Error(`插件读取图片失败：HTTP ${response.status}\n${url}`);
  const originalBlob = await response.blob();
  const blob = originalBlob.type.startsWith('image/')
    ? await compressImageBlob(originalBlob)
    : originalBlob;
  const dataUrl = await blobToDataUrl(blob || originalBlob);
  return {
    sourceUrl: url,
    name: imageFileName(url, index).replace(/\.[^.]+$/, '.jpg'),
    contentType: 'image/jpeg',
    dataBase64: dataUrl.split(',')[1] || arrayBufferToBase64(await (blob || originalBlob).arrayBuffer())
  };
}

async function ensureContentScript(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['src/content.js']
  });
}

async function extractTweetWithFallback(tab) {
  try {
    return await sendMessage(tab.id, { type: 'EXTRACT_X_TWEET' });
  } catch (error) {
    if (!String(error.message).includes('Receiving end does not exist')) throw error;
    setStatus('页面脚本未加载，正在自动注入后重试...');
    await ensureContentScript(tab.id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return sendMessage(tab.id, { type: 'EXTRACT_X_TWEET' });
  }
}

async function uploadImageUrls(imageUrls, config) {
  const attachments = [];
  for (const [index, imageUrl] of imageUrls.entries()) {
    setStatus(`正在读取图片 ${index + 1}/${imageUrls.length}...`);
    const file = await fetchImageFile(imageUrl, index);

    const kb = Math.round((file.dataBase64.length * 3 / 4) / 1024);
    setStatus(`正在上传图片 ${index + 1}/${imageUrls.length}（约 ${kb} KB）...`);
    attachments.push(await uploadBitableFile(config, file));
  }
  return attachments;
}

function userFacingError(error) {
  if (String(error.message || '').includes('Failed to fetch')) {
    return `${error.message}\n\n浏览器未能访问飞书开放平台或图片地址。请确认网络可访问 open.feishu.cn，并检查插件权限是否已重新加载。`;
  }
  return error.message || String(error);
}

saveSetupButton.addEventListener('click', async () => {
  saveSetupButton.disabled = true;
  setStatus('正在保存配置并检查授权...');
  try {
    const setupPayload = {
      feishuBaseUrl: inputs.feishuBaseUrl.value.trim(),
      feishuAppId: inputs.feishuAppId.value.trim(),
      feishuAppSecret: inputs.feishuAppSecret.value.trim()
    };

    if (!setupPayload.feishuBaseUrl) throw new Error('请填写飞书多维表完整地址');
    if (!setupPayload.feishuAppId || !setupPayload.feishuAppSecret) throw new Error('请填写飞书 App ID 和 App Secret');
    if (setupPayload.feishuAppSecret === setupPayload.feishuAppId || setupPayload.feishuAppSecret.startsWith('cli_')) {
      throw new Error('飞书 App Secret 填写错误：App Secret 不是 App ID，通常不会以 cli_ 开头。');
    }

    const parsed = parseFeishuBaseUrl(setupPayload.feishuBaseUrl);
    const baseToken = await resolveWikiBaseToken(setupPayload, parsed);

    await storageSet({
      configured: true,
      feishuBaseUrl: setupPayload.feishuBaseUrl,
      feishuAppId: setupPayload.feishuAppId,
      feishuAppSecret: setupPayload.feishuAppSecret,
      baseToken,
      tableId: parsed.tableId,
      viewId: parsed.viewId
    });
    showSetup(false);
    setStatus('配置已保存。固定映射：prompt=文字，视图=附件图片，来源=链接。', 'success');
  } catch (error) {
    setStatus(`配置失败：${userFacingError(error)}`, 'error');
  } finally {
    saveSetupButton.disabled = false;
  }
});

saveTweetButton.addEventListener('click', async () => {
  saveTweetButton.disabled = true;
  setStatus('正在提取贴文内容...');
  try {
    const config = await loadSavedConfig();
    if (!config.configured || !config.feishuAppId || !config.feishuAppSecret || !config.baseToken || !config.tableId) {
      throw new Error('配置缺失，请重新填写飞书多维表地址、App ID 和 App Secret。');
    }

    const tab = await getActiveTab();
    const extracted = await extractTweetWithFallback(tab);
    if (!extracted?.ok) throw new Error(extracted?.error || '提取失败');

    const imageUrls = Array.isArray(extracted.tweet.imageUrls) ? extracted.tweet.imageUrls : [];
    const attachments = imageUrls.length > 0
      ? await uploadImageUrls(imageUrls, config)
      : [];

    setStatus('正在写入飞书多维表...');
    const fields = buildRecordFields(extracted.tweet, []);
    const record = await createRecord(config, fields);

    if (attachments.length > 0) {
      setStatus('正在写入图片附件...');
      await updateRecord(config, record.record_id, { [FIELD_CONFIG.viewField]: attachments });
    }

    setStatus(`已保存到飞书：${record.record_id}`, 'success');
  } catch (error) {
    setStatus(`失败：${userFacingError(error)}`, 'error');
  } finally {
    saveTweetButton.disabled = false;
  }
});

resetButton.addEventListener('click', async () => {
  tokenCache = null;
  await storageRemove(['configured', 'feishuBaseUrl', 'feishuAppId', 'feishuAppSecret', 'baseToken', 'tableId', 'viewId']);
  inputs.feishuBaseUrl.value = '';
  inputs.feishuAppId.value = '';
  inputs.feishuAppSecret.value = '';
  showSetup(true);
  setStatus('已进入重新配置模式。');
});

loadInitialState();
