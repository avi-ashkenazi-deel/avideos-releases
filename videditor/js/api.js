async function req(method, url, body, headers = {}) {
  const r = await fetch(url, { method, headers: body && !(body instanceof Blob) ? { 'Content-Type': 'application/json', ...headers } : headers, body: body && !(body instanceof Blob) ? JSON.stringify(body) : body });
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw Object.assign(new Error(data?.error || data || r.statusText), { status: r.status }); // the status says why: 404 = it is no longer there
  return data;
}
let capsOnce = null;
export const api = {
  state: () => req('GET', '/api/state'),
  project: (id) => req('GET', `/api/projects/${id}`),
  createProject: (b) => req('POST', '/api/projects', b),
  updateProject: (id, b) => req('PATCH', `/api/projects/${id}`, b),
  deleteProject: (id, deleteFolder) => req('DELETE', `/api/projects/${id}${deleteFolder ? '?deleteFolder=1' : ''}`),
  detect: (p) => req('GET', `/api/detect?path=${encodeURIComponent(p)}`),
  capabilities: () => (capsOnce ||= req('GET', '/api/capabilities').catch((e) => { capsOnce = null; throw e; })), // rarely changes: once per page
  saveFile: (id, p, text) => req('PUT', `/api/projects/${id}/files?path=${encodeURIComponent(p)}`, new Blob([text], { type: 'text/plain' })),
  updateClip: (id, clipId, b) => req('PATCH', `/api/projects/${id}/clips/${encodeURIComponent(clipId)}`, b),
  chat: (id) => req('GET', `/api/projects/${id}/chat`),
  agent: (id, message, extra) => req('POST', `/api/projects/${id}/agent`, { message, ...extra }),
  agentReset: (id) => req('POST', `/api/projects/${id}/agent/reset`, {}),
  unqueue: (id, queueId) => req('DELETE', `/api/projects/${id}/agent/queue/${queueId}`),
  agentCancel: (id) => req('POST', `/api/projects/${id}/agent/cancel`, {}),
  /** A remake: 'start' builds the next shot and goes on from there, 'stop' stops after what is built. */
  remake: (id, action, extra) => req('POST', `/api/projects/${id}/remake`, { action, ...extra }),
  /** A new project that remakes a video. The server studies the file before it answers. onProgress: 0..1 of the upload. */
  createRemake: (file, { name = '', notes = '', rights = false } = {}, onProgress) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/remake');
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    x.setRequestHeader('X-Name', encodeURIComponent(name));
    x.setRequestHeader('X-Notes', encodeURIComponent(notes));
    if (rights) x.setRequestHeader('X-Rights', '1');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => { try { const d = JSON.parse(x.responseText); if (x.status >= 400) reject(new Error(d.error || x.statusText)); else resolve(d); } catch (e) { reject(e); } };
    x.onerror = () => reject(new Error('Upload failed'));
    x.send(file);
  }),
  job: (id) => req('GET', `/api/jobs/${id}`),
  assets: (id) => req('GET', `/api/projects/${id}/assets`),
  analyze: (id, force) => req('POST', `/api/projects/${id}/assets/analyze`, { force: !!force }),
  insertClip: (id, b) => req('POST', `/api/projects/${id}/clips`, b),
  splitClip: (id, clipId, at) => req('POST', `/api/projects/${id}/clips/${encodeURIComponent(clipId)}/split`, { at }),
  removeClip: (id, clipId) => req('DELETE', `/api/projects/${id}/clips/${encodeURIComponent(clipId)}`),
  closeGap: (id, ids, length) => req('POST', `/api/projects/${id}/ripple`, { ids, by: -length }),
  brand: (id) => req('GET', `/api/projects/${id}/brand`),
  variants: (id) => req('GET', `/api/projects/${id}/variants`),
  createVariant: (id, name, from) => req('POST', `/api/projects/${id}/variants`, { name, from }),
  renameVariant: (id, entry, name) => req('POST', `/api/projects/${id}/variants`, { entry, rename: name }),
  activateVariant: (id, entry) => req('POST', `/api/projects/${id}/variants`, { activate: entry }),
  deleteVariant: (id, entry) => req('DELETE', `/api/projects/${id}/variants?entry=${encodeURIComponent(entry)}`),
  history: (id, all) => req('GET', `/api/projects/${id}/history${all ? '?all=1' : ''}`),
  restore: (id, file) => req('POST', `/api/projects/${id}/history`, { file }),
  visuals: (id) => req('GET', `/api/projects/${id}/visuals`),
  duck: (id, entry) => req('GET', `/project-files/${id}/${String(entry || 'index.html').split('/').map(encodeURIComponent).join('/')}?duck=1`), // the volume curves of clips with data-duck
  renderPlan: (id) => req('GET', `/api/projects/${id}/render-plan`),
  revealVersion: (id) => req('POST', `/api/versions/${id}/reveal`),
  renderStatus: (id, { sound = false } = {}) => req('GET', `/api/projects/${id}/render-status${sound ? '?sound=1' : ''}`),
  renderStop: (id) => req('POST', `/api/projects/${id}/render/stop`, {}),
  transcript: (id, entry) => req('GET', `/api/projects/${id}/transcript${entry ? `?entry=${encodeURIComponent(entry)}` : ''}`),
  transcribeAgain: (id, rel) => req('POST', `/api/projects/${id}/transcribe`, { rel }),
  diagnose: (projectId, agent) => req('GET', `/api/agent/diagnose?${new URLSearchParams({ ...(projectId ? { projectId } : {}), ...(agent ? { agent } : {}) })}`),
  saveBrand: (id, b) => req('PUT', `/api/projects/${id}/brand`, b),
  composition: (id, t) => req('GET', `/api/projects/${id}/composition${t !== undefined ? `?t=${t}` : ''}`),
  files: (id) => req('GET', `/api/projects/${id}/files`),
  file: (id, p) => req('GET', `/api/projects/${id}/files?path=${encodeURIComponent(p)}`),
  prompt: (id, versionId) => req('GET', `/api/projects/${id}/prompt${versionId ? `?versionId=${versionId}` : ''}`),
  version: (id) => req('GET', `/api/versions/${id}`),
  updateVersion: (id, b) => req('PATCH', `/api/versions/${id}`, b),
  render: (id, b) => req('POST', `/api/projects/${id}/render`, b || {}),
  feedback: (params) => req('GET', `/api/feedback?${new URLSearchParams(params)}`),
  feedbackItem: (id) => req('GET', `/api/feedback/${id}`),
  postFeedback: (b) => req('POST', '/api/feedback', b),
  updateFeedback: (id, b) => req('PATCH', `/api/feedback/${id}`, b),
  deleteFeedback: (id) => req('DELETE', `/api/feedback/${id}`),
  /** Upload a video file as a new version, with progress callback 0..1 */
  upload: (projectId, file, notes, onProgress) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/projects/${projectId}/versions`);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    x.setRequestHeader('X-Notes', encodeURIComponent(notes || ''));
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => { try { const d = JSON.parse(x.responseText); if (x.status >= 400) reject(new Error(d.error || x.statusText)); else resolve(d); } catch (e) { reject(e); } };
    x.onerror = () => reject(new Error('Upload failed'));
    x.send(file);
  }),
};
