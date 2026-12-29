'use strict';

let S = null;
let staticMode = false; // GitHub Pages 等静态托管模式：只读展示，数据来自 data/db.json
let page = 'home';
let adminToken = sessionStorage.getItem('lz_admin') || '';
let statsSub = 'rank';
let schedFilter = 'all';
let feeFilter = 'all';
let adminSub = 'notice';
let networkInfo = null;

const $app = document.getElementById('app');
const $modal = document.getElementById('modalRoot');
const $toast = document.getElementById('toast');

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function uid(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
function isAdmin() { return !!adminToken; }
function readFileText(file) {
  if (file.text) return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('文件读取失败'));
    r.readAsText(file, 'utf-8');
  });
}
function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('文件读取失败'));
    r.readAsDataURL(file);
  });
}

// 大文件分片上传：每片 2MB，支持断点续传与失败重试
async function uploadLargeFile(file, onProgress) {
  let mime = file.type;
  if (!mime) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    mime = { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/x-m4v',
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }[ext] || '';
  }
  const init = await api('/api/upload/init', {
    method: 'POST',
    body: JSON.stringify({ name: file.name, size: file.size, lastModified: file.lastModified || 0, mime }),
  });
  const { uploadId, chunkSize, total } = init;
  const done = new Set(init.uploaded || []);
  for (let i = 0; i < total; i++) {
    if (done.has(i)) { onProgress((i + 1) / total, i + 1, total); continue; }
    const slice = file.slice(i * chunkSize, Math.min((i + 1) * chunkSize, file.size));
    const dataUrl = await readFileDataUrl(slice);
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        await api('/api/upload/chunk', {
          method: 'POST',
          body: JSON.stringify({ uploadId, index: i, data: dataUrl }),
        });
        ok = true;
      } catch (e) {
        if (attempt === 2) throw new Error(`第 ${i + 1}/${total} 片上传失败：${e.message}`);
      }
    }
    onProgress((i + 1) / total, i + 1, total);
  }
  return api('/api/upload/complete', {
    method: 'POST',
    body: JSON.stringify({ uploadId, mime }),
  });
}

let toastTimer;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 2200);
}

async function api(url, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (adminToken) headers.Authorization = 'Bearer ' + adminToken;
  const res = await fetch(url, { ...opts, headers });
  let data;
  try { data = await res.json(); } catch (_) { data = {}; }
  if (!res.ok) {
    const err = new Error(data.error || '请求失败');
    err.status = res.status;
    throw err;
  }
  return data;
}

async function load() {
  try {
    S = await api('/api/state');
    staticMode = false;
  } catch (err) {
    // 静态托管（GitHub Pages）：后端接口不可用时改读仓库中的 data/db.json
    const r = await fetch('data/db.json', { cache: 'no-store' });
    if (!r.ok) throw err;
    S = await r.json();
    staticMode = true;
    adminToken = '';
    sessionStorage.removeItem('lz_admin');
    // 图片路径由 /uploads/ 转为相对路径 uploads/，适配 Pages 子目录
    if (Array.isArray(S.media)) {
      S.media.forEach(x => { if (x.url && x.url.startsWith('/uploads/')) x.url = x.url.slice(1); });
    }
  }
  try { networkInfo = await api('/api/network'); } catch (_) { networkInfo = null; }
  render();
}

async function save() {
  if (staticMode) {
    toast('静态分享版不可在线录入，请在本机录入后同步到线上');
    return false;
  }
  try {
    await api('/api/state', { method: 'PUT', body: JSON.stringify(S) });
    return true;
  } catch (e) {
    if (e.status === 401) {
      adminToken = '';
      sessionStorage.removeItem('lz_admin');
      toast('登录已过期，请重新输入口令');
      render();
      openLogin();
    } else {
      toast('保存失败：' + e.message);
    }
    return false;
  }
}

function team(id) { return S.teams.find(t => t.id === id) || { name: '未知', color: '#aaa', short: '?' }; }
function teamIcon(t, cls = '') {
  return `<span class="team-icon${cls ? ' ' + cls : ''}" style="background:${esc(t.color)}" title="${esc(t.name)}">${esc(t.short || t.name.slice(0, 1))}</span>`;
}
function player(id) { return S.players.find(p => p.id === id); }
function teamName(id) { return team(id).name; }
function fmtDate(s) {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[2])}月${Number(m[3])}日` : String(s);
}
function weekday(s) {
  if (!s) return '';
  const d = new Date(s + 'T12:00:00');
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()] || '';
}
function money(n) { return '¥' + Number(n || 0).toFixed(2); }

function shareUrl() {
  const custom = ((S && S.settings && S.settings.publicBaseUrl) || '').trim();
  if (custom) return custom.replace(/\/$/, '');
  if (networkInfo && networkInfo.lanUrl) return networkInfo.lanUrl;
  if (networkInfo && networkInfo.localUrl) return networkInfo.localUrl;
  // 兼容 GitHub Pages 子路径（https://用户名.github.io/仓库名/）
  return location.origin + location.pathname.replace(/index\.html$/, '').replace(/\/$/, '');
}

function renderQr() {
  const box = document.getElementById('shareQr');
  if (!box || !window.QRCode) return;
  box.innerHTML = '';
  try {
    new window.QRCode(box, {
      text: shareUrl(), width: 104, height: 104,
      colorDark: '#20242b', colorLight: '#ffffff',
      correctLevel: window.QRCode.CorrectLevel ? window.QRCode.CorrectLevel.M : 0,
    });
  } catch (_) { /* 二维码不可用时仍显示文字地址 */ }
}

function embedUrl(url) {
  const u = String(url || '');
  const bv = u.match(/[?&/]BV([A-Za-z0-9]+)/) || u.match(/BV([A-Za-z0-9]{10})/);
  if (bv) return `https://player.bilibili.com/player.html?bvid=BV${bv[1]}&high_quality=1`;
  const yt = u.match(/youtu\.be\/([\w-]+)/) || u.match(/[?&]v=([\w-]+)/);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}`;
  return '';
}

function standings() {
  const rows = S.teams.map(t => ({
    id: t.id, name: t.name, color: t.color, p: 0, w: 0, d: 0, l: 0,
    gf: 0, ga: 0, gd: 0, pts: 0,
  }));
  const map = Object.fromEntries(rows.map(r => [r.id, r]));
  S.matches.filter(m => m.status === 'finished' && m.homeScore != null && m.awayScore != null).forEach(m => {
    const a = map[m.homeTeamId], b = map[m.awayTeamId];
    if (!a || !b) return;
    const hs = Number(m.homeScore), as = Number(m.awayScore);
    a.p++; b.p++; a.gf += hs; a.ga += as; b.gf += as; b.ga += hs;
    if (hs > as) { a.w++; b.l++; a.pts += 3; }
    else if (hs < as) { b.w++; a.l++; b.pts += 3; }
    else { a.d++; b.d++; a.pts++; b.pts++; }
  });
  rows.forEach(r => { r.gd = r.gf - r.ga; });
  rows.sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || a.name.localeCompare(b.name, 'zh'));
  return rows;
}

function leaderboard(type) {
  const map = {};
  const add = (pid, tid, n) => {
    if (!pid) return;
    const p = player(pid);
    if (!p) return;
    const key = p.id;
    if (!map[key]) map[key] = { id: p.id, name: p.name, teamId: p.teamId, n: 0 };
    map[key].n += n;
  };
  // 射手榜只统计进球球员，助攻榜只统计助攻球员，二者互不混算
  if (type === 'goal' || type === 'assist') {
    S.events.forEach(e => {
      if (e.type === 'goal') {
        if (type === 'goal') add(e.playerId, e.teamId, 1);
        if (type === 'assist' && e.assisterId) add(e.assisterId, e.teamId, 1);
      } else if (e.type === 'assist' && type === 'assist') {
        add(e.playerId, e.teamId, 1);
      }
    });
  }
  if (type === 'rating') {
    const agg = {};
    S.performances.forEach(x => {
      const r = Number(x.rating);
      if (!x.playerId || !r) return;
      if (!agg[x.playerId]) agg[x.playerId] = { sum: 0, n: 0 };
      agg[x.playerId].sum += r;
      agg[x.playerId].n++;
    });
    return Object.entries(agg).map(([id, v]) => {
      const p = player(id);
      return { id, name: p ? p.name : '未知', teamId: p ? p.teamId : '', n: Math.round(v.sum / v.n * 10) / 10, games: v.n };
    }).sort((a, b) => b.n - a.n);
  }
  return Object.values(map).sort((a, b) => b.n - a.n);
}

function render(keepScroll = false) {
  const y = window.scrollY || 0;
  document.body.classList.toggle('wide-page', page === 'schedule');
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const views = { home: viewHome, schedule: viewSchedule, stats: viewStats, media: viewMedia, fees: viewFees, admin: viewAdmin };
  $app.innerHTML = `<div class="page">${(views[page] || viewHome)()}</div>`;
  window.scrollTo({ top: keepScroll ? y : 0, behavior: 'instant' });
  setTimeout(renderQr, 0);
}

function viewHome() {
  const finished = S.matches.filter(m => m.status === 'finished');
  const goals = S.events.filter(e => e.type === 'goal').length;
  const next = S.matches.filter(m => m.status === 'scheduled').sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[0];
  const notices = S.announcements.slice().sort((a, b) => (b.pinned - a.pinned) || String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 2);
  const days = next ? Math.ceil((new Date(next.date + 'T' + next.time) - new Date()) / 86400000) : null;
  const pub = staticMode ? shareUrl() : ((networkInfo && networkInfo.publicUrl) || '');
  return `
    <div class="card hero">
      <div class="hero-title">荔中联足球队2027年贺岁杯</div>
      <div class="hero-sub">7人制双循环 · 五队20场 · 以球会友贺岁迎新</div>
      <div class="hero-note">${next ? `下一场：${esc(teamName(next.homeTeamId))} vs ${esc(teamName(next.awayTeamId))} · ${fmtDate(next.date)} ${weekday(next.date)} ${esc(next.time || '20:30')} 开球（20:30-22:30 时段）${days > 0 ? `（${days}天后）` : ''}` : '全部赛程已结束，感谢各位队友！'}</div>
    </div>
    <div class="stat-grid">
      <div class="stat-box"><div class="stat-num">${S.teams.length}</div><div class="stat-label">参赛队伍</div></div>
      <div class="stat-box"><div class="stat-num">${S.players.length}</div><div class="stat-label">球员</div></div>
      <div class="stat-box"><div class="stat-num">${finished.length}</div><div class="stat-label">已赛场次</div></div>
      <div class="stat-box"><div class="stat-num">${goals}</div><div class="stat-label">总进球</div></div>
    </div>
    ${isAdmin() ? `<div class="quick-actions" style="margin-top:12px">
      <button class="btn" data-act="quick-result">快速录入比赛</button>
      <button class="btn ghost" data-act="media-page">上传精彩瞬间</button>
    </div>` : ''}
    <div class="section-title">分组一览</div>
    <div class="card">
      ${S.teams.map(t => {
        const n = S.players.filter(p => p.teamId === t.id).length;
        return `<div class="between" style="padding:7px 0">
          <div class="row"><span class="team-dot" style="background:${esc(t.color)}"></span><b>${esc(t.name)}</b><span class="small muted">${esc(t.slogan)}</span></div>
          <span class="pill">${n}人</span>
        </div>`;
      }).join('')}
    </div>
    <div class="section-title">赛事公告</div>
    <div class="card">
      ${notices.length ? notices.map(n => `
        <div class="notice-item">
          <div class="notice-title">${n.pinned ? '<span class="pill red">置顶</span>' : ''}${esc(n.title)}</div>
          <div class="notice-content">${esc(n.content)}</div>
          <div class="notice-meta">${esc(String(n.createdAt || '').slice(0, 10))}</div>
        </div>`).join('') : '<div class="empty">暂无公告</div>'}
    </div>
    <div class="section-title">分享给队友</div>
    <div class="card share-card">
      <div class="between"><b>分享给队友</b><span class="pill ${pub ? 'green' : 'orange'}">${staticMode ? '永久在线' : pub ? '公网已开通' : '局域网模式'}</span></div>
      <div class="share-url" id="shareUrlText">${esc(shareUrl())}</div>
      <div class="row" style="align-items:flex-start">
        <div class="qr-box" id="shareQr"></div>
        <div class="share-tip grow">${staticMode
          ? '这是固定在线地址。把二维码或链接发到微信群，队友随时点开即可查看赛程、比分、数据和精彩视频，<b>无需口令、无需同一 WiFi、不会过期</b>。<br>数据由组委会同步更新，刷新页面即可看到最新内容。'
          : pub
          ? '公网隧道已自动开启。把上面的 <b>https 地址</b>发到微信群，外地球友用手机微信点开即可查看赛程、比分、数据和精彩视频，<b>无需口令、无需同一 WiFi</b>。<br>管理员电脑关机或关闭分享窗口后地址失效，下次运行会生成新地址。'
          : '把上面的地址发到微信群，同一 WiFi 下队友点开就能看赛程、比分和精彩视频，<b>无需口令</b>。<br>要让外地球友也能看：双击运行「一键公网分享.bat」，自动生成公网地址并更新本页二维码。'}</div>
      </div>
      <button class="btn ghost small" style="margin-top:10px" data-act="copy-share">复制地址</button>
    </div>`;
}

function matchCardHtml(m) {
  const h = team(m.homeTeamId), a = team(m.awayTeamId);
  const done = m.status === 'finished' && m.homeScore != null && m.awayScore != null;
  return `<div class="card match-card" data-match="${esc(m.id)}">
    <div class="match-head"><span>第${m.round || '-'}轮 · ${fmtDate(m.date)} ${weekday(m.date)} 20:30-22:30 · ${esc(m.format || '7人制')}</span><span class="pill ${done ? 'green' : ''}">${done ? '已结束' : '未开赛'}</span></div>
    <div class="tiny muted" style="margin-top:7px">上半场 ${esc(m.half1 || m.time || '20:30')} · 下半场 ${esc(m.half2 || '21:30')}（每半场30分钟，与另一场交叉进行）</div>
    <div class="match-main">
      <div class="team-side"><div class="team-name">${teamIcon(h)}${esc(h.name)}</div></div>
      <div class="score ${done ? '' : 'pending'}">${done ? `${Number(m.homeScore)} : ${Number(m.awayScore)}` : 'VS'}</div>
      <div class="team-side"><div class="team-name">${esc(a.name)}${teamIcon(a, 'team-icon-right')}</div></div>
    </div>
    <div class="match-foot">
      <span>场地：${esc(m.venue || '待定')}</span>
      <span class="row" style="gap:6px">
        <button class="btn ghost small" data-act="match-detail" data-id="${esc(m.id)}">详情</button>
        ${isAdmin() ? `<button class="btn small" data-act="match-result" data-id="${esc(m.id)}">${done ? '修改' : '录入'}</button>` : ''}
      </span>
    </div>
  </div>`;
}

function scheduleTableHtml(list) {
  // 详细赛程表仅作展示：管理员也不在表内录入，比分/状态/操作列已移除
  return `<div class="card sched-sheet">
    <div class="sched-sheet-title"><span>📅</span>详细赛程表<span class="pill green">${list.length} 场</span></div>
    <div class="sched-sheet-sub">7人制双循环 · 单场地交叉 · 每半场30分钟<span class="sched-swipe-tip"> · 左右滑动查看完整表格</span></div>
    <div class="sched-sheet-scroll"><table class="sched-sheet-table">
      <thead><tr>
        <th>轮次</th><th>日期</th><th>星期</th><th>时间</th><th>对阵（主队 VS 客队）</th><th>球场</th>
      </tr></thead>
      <tbody>${list.map(m => {
        const h = team(m.homeTeamId), a = team(m.awayTeamId);
        return `<tr data-row-match="${esc(m.id)}">
          <td class="sched-round">第${m.round}轮</td>
          <td>${esc(m.date)}</td>
          <td>${weekday(m.date)}</td>
          <td class="sched-time"><div><span class="sched-tag">上</span>${esc(m.half1 || m.time || '')}</div><div><span class="sched-tag">下</span>${esc(m.half2 || '')}</div></td>
          <td class="sched-matchup"><span class="sched-team-full">${teamIcon(h)}${esc(h.name)}</span><span class="sched-vs">VS</span><span class="sched-team-full">${teamIcon(a)}${esc(a.name)}</span></td>
          <td class="sched-venue">${esc(m.venue || '待定')}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    <div class="sched-foot">完整赛程一览 · 数据实时同步 · 点击某行查看对应比赛</div>
  </div>`;
}

function viewSchedule() {
  const list = S.matches.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const shown = list.filter(m => schedFilter === 'all' || (schedFilter === 'done' ? m.status === 'finished' : m.status !== 'finished'));
  return `
    <div class="seg">
      ${[['all', '全部'], ['pending', '未开赛'], ['done', '已结束']].map(([k, v]) =>
        `<button class="${schedFilter === k ? 'active' : ''}" data-act="sched-filter" data-v="${k}">${v}</button>`).join('')}
    </div>
    <div class="schedule-layout">
      <aside class="schedule-aside">${scheduleTableHtml(list)}</aside>
      <div class="schedule-list">
        ${shown.length ? shown.map(matchCardHtml).join('') : '<div class="card empty">暂无比赛</div>'}
        <div class="small muted center" style="margin-top:10px">赛程与比分由管理员更新，数据实时同步</div>
      </div>
    </div>`;
}

function rankTableHtml() {
  const rows = standings();
  return `<div class="card" style="overflow-x:auto"><table class="rank-table">
    <thead><tr><th>排名</th><th>队伍</th><th class="num">赛</th><th class="num">胜</th><th class="num">平</th><th class="num">负</th><th class="num">进/失</th><th class="num">净</th><th class="num">积分</th></tr></thead>
    <tbody>${rows.map((r, i) => {
      const t = team(r.id) || r;
      const icon = t.short || r.name.slice(0, 1);
      return `<tr>
        <td><span class="rank-badge ${i === 0 ? 'gold' : i === 1 ? 'silver' : i === 2 ? 'bronze' : ''}">${i + 1}</span></td>
        <td><span class="rank-team-icon" style="background:${esc(r.color)}" title="${esc(r.name)}">${esc(icon)}</span><b>${esc(r.name)}</b></td>
        <td class="num">${r.p}</td><td class="num">${r.w}</td><td class="num">${r.d}</td><td class="num">${r.l}</td>
        <td class="num" style="white-space:nowrap;font-size:13px">${r.gf}/${r.ga}</td>
        <td class="num">${r.gd > 0 ? '+' : ''}${r.gd}</td><td class="num"><b>${r.pts}</b></td>
      </tr>`;
    }).join('')}</tbody>
  </table></div><div class="small muted" style="margin:8px 2px">同分依次比较净胜球、进球数</div>`;
}

function barsHtml(list, unit, rating = false) {
  if (!list.length) return '<div class="card empty">暂无数据，比赛结束后自动更新</div>';
  const max = list[0].n || 1;
  return `<div class="card">${list.map((x, i) => {
    const t = team(x.teamId);
    return `<div class="bar-row">
      <div class="bar-rank">${i + 1}</div>
      <div class="bar-name" title="${esc(x.name)}">${esc(x.name)}<div class="tiny muted">${esc(t.short || t.name)}</div></div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, x.n / max * 100)}%;background:${rating ? 'linear-gradient(90deg,#3a6fb5,#6aa0d8)' : ''}"></div></div>
      <div class="bar-val">${x.n}${rating ? '' : `<div class="tiny muted">${unit}</div>`}</div>
    </div>`;
  }).join('')}</div>`;
}

function teamsHtml() {
  return S.teams.map(t => {
    const ps = S.players.filter(p => p.teamId === t.id).sort((a, b) => a.number - b.number);
    return `<div class="card team-block">
      <div class="team-head"><span class="team-dot" style="background:${esc(t.color)}"></span>${esc(t.name)}<span class="team-slogan">${esc(t.slogan)}</span><span class="pill" style="margin-left:auto">${ps.length}人</span></div>
      <div class="player-list">${ps.map(p => `<span class="player-chip ${p.note ? 'note' : ''}"><b>${esc(p.number || '-')}</b>${esc(p.name)}<span class="tiny muted"> ${esc(p.position)}</span>${p.note ? `<span class="tiny"> · ${esc(p.note)}</span>` : ''}</span>`).join('')}</div>
    </div>`;
  }).join('');
}

function viewStats() {
  const subs = [['rank', '排名'], ['goal', '射手榜'], ['assist', '助攻榜'], ['rating', '表现'], ['team', '队伍']];
  let body = '';
  if (statsSub === 'rank') body = rankTableHtml();
  else if (statsSub === 'goal') body = barsHtml(leaderboard('goal'), '球');
  else if (statsSub === 'assist') body = barsHtml(leaderboard('assist'), '次');
  else if (statsSub === 'rating') body = `<div class="seg" style="background:transparent;padding:0"><div class="small muted">平均评分（满分10分，需至少被评分1场）</div></div>` + barsHtml(leaderboard('rating'), '', true);
  else body = teamsHtml();
  return `<div class="seg">${subs.map(([k, v]) => `<button class="${statsSub === k ? 'active' : ''}" data-act="stats-sub" data-v="${k}">${v}</button>`).join('')}</div>${body}`;
}

function viewMedia() {
  const list = (S.media || []).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const addForm = isAdmin() ? `
    <div class="card">
      <div class="field-row">
        <div class="field"><label>类型</label><select id="mediaType">
          <option value="image">图片</option><option value="video">视频文件</option><option value="link">外部视频链接</option>
        </select></div>
        <div class="field"><label>标题</label><input id="mediaTitle" placeholder="例如：决赛精彩瞬间"></div>
      </div>
      <div class="field"><label>说明（选填）</label><input id="mediaCaption" placeholder="一句话描述"></div>
      <div class="field" id="mediaUrlField" style="display:none"><label>视频网址（B站 / YouTube / 其他）</label><input id="mediaUrl" placeholder="https://..."></div>
      <div class="field" id="mediaFileField"><label>从手机选择图片或视频（单个不超过 300MB）</label><input id="mediaFile" type="file" accept="image/*,video/*"></div>
      <div id="uploadProgress" style="display:none;margin-bottom:12px">
        <div class="between small muted" style="margin-bottom:5px"><span id="uploadText">准备上传…</span><b id="uploadPercent">0%</b></div>
        <div class="bar-track"><div class="bar-fill" id="uploadBar" style="width:0%"></div></div>
      </div>
      <button class="btn block" data-act="media-submit">保存到精彩时刻</button>
      <div class="small muted" style="margin-top:8px">大视频采用分片上传，可断点续传；上传后全队可在线播放、拖动进度。手机拍的 4K 视频建议先压缩为 1080p，上传更快。</div>
    </div>` : '';
  const cards = list.map(item => {
    const embed = item.type === 'link' ? embedUrl(item.url) : '';
    let thumb;
    if (item.type === 'image') thumb = `<img class="media-thumb" src="${esc(item.url)}" loading="lazy" alt="${esc(item.title)}">`;
    else if (item.type === 'video') thumb = `<video class="media-video" src="${esc(item.url)}" controls playsinline webkit-playsinline x5-playsinline preload="metadata"></video>`;
    else if (embed) thumb = `<iframe class="media-iframe" src="${esc(embed)}" scrolling="no" frameborder="0" allowfullscreen></iframe>`;
    else thumb = `<div class="media-empty-link">外部视频链接</div>`;
    return `<div class="media-item">
      ${thumb}
      <div class="media-body">
        <div class="between"><div class="media-title">${esc(item.title || '未命名')}</div>
          ${isAdmin() ? `<button class="btn ghost small" data-act="media-del" data-id="${esc(item.id)}">删</button>` : ''}</div>
        ${item.caption ? `<div class="media-caption">${esc(item.caption)}</div>` : ''}
        <div class="between" style="margin-top:6px">
          <span class="tiny muted">${esc(String(item.createdAt || '').slice(0, 10))}</span>
          ${item.type === 'link' && !embed ? `<a class="btn outline small" href="${esc(item.url)}" target="_blank" rel="noopener">打开视频</a>` : ''}
        </div>
      </div>
    </div>`;
  }).join('');
  return `
    <div class="between" style="margin-bottom:10px">
      <div><b>精彩时刻</b><div class="small muted">赛场的照片、视频与外部链接</div></div>
      ${isAdmin() ? `<button class="btn small" data-act="media-page-top">＋ 添加</button>` : ''}
    </div>
    ${addForm}
    ${list.length ? `<div class="media-grid">${cards}</div>` : '<div class="card empty">还没有精彩内容，管理员可上传照片或视频。</div>'}`;
}

function viewFees() {
  const inc = S.fees.filter(f => f.type === 'income').reduce((s, f) => s + Number(f.amount || 0), 0);
  const out = S.fees.filter(f => f.type === 'expense').reduce((s, f) => s + Number(f.amount || 0), 0);
  const list = S.fees.filter(f => feeFilter === 'all' || f.type === feeFilter).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return `
    <div class="fee-summary">
      <div class="fee-box in"><div class="v">${money(inc)}</div><div class="l">收入</div></div>
      <div class="fee-box out"><div class="v">${money(out)}</div><div class="l">支出</div></div>
      <div class="fee-box bal"><div class="v">${money(inc - out)}</div><div class="l">结余</div></div>
    </div>
    ${isAdmin() ? `<div style="margin:12px 0"><button class="btn block" data-act="fee-add">＋ 记一笔</button></div>` : ''}
    <div class="seg">
      ${[['all', '全部'], ['income', '收入'], ['expense', '支出']].map(([k, v]) => `<button class="${feeFilter === k ? 'active' : ''}" data-act="fee-filter" data-v="${k}">${v}</button>`).join('')}
    </div>
    <div class="card">
      ${list.length ? list.map(f => `<div class="fee-item">
        <span class="pill ${f.type === 'income' ? 'green' : 'red'}">${f.type === 'income' ? '收' : '支'}</span>
        <div class="grow"><div style="font-weight:600">${esc(f.category || '未分类')}</div>
          <div class="tiny muted">${fmtDate(f.date)} · ${esc(f.payer || '-')}${f.note ? ' · ' + esc(f.note) : ''}</div></div>
        <div class="fee-amt ${f.type}">${f.type === 'income' ? '+' : '-'}${money(f.amount).slice(1)}</div>
        ${isAdmin() ? `<button class="btn ghost small" data-act="fee-del" data-id="${esc(f.id)}">删</button>` : ''}
      </div>`).join('') : '<div class="empty">暂无费用记录</div>'}
    </div>`;
}

function viewAdmin() {
  if (staticMode) {
    return `<div class="card hero">
      <div class="hero-title">静态分享版</div>
      <div class="hero-sub">本页供队友查看赛程、比分、数据与精彩时刻</div>
      <div class="divider"></div>
      <div class="small muted">数据由组委会维护并同步更新。如需录入或修改，请在本机运行「启动网站.bat」，完成后双击「同步到线上.bat」即可更新本页。</div>
    </div>`;
  }
  if (!isAdmin()) {
    return `<div class="card hero">
      <div class="hero-title">管理入口</div>
      <div class="hero-sub">仅组委会成员可录入与维护数据</div>
      <div class="divider"></div>
      <div class="field"><label>管理口令</label><input id="adminCode" type="password" inputmode="numeric" placeholder="请输入管理口令"></div>
      <button class="btn block" data-act="login">进入管理</button>
      <div class="small muted" style="margin-top:10px">口令由组委会保管，不提供给普通队友。</div>
    </div>`;
  }
  const subs = [['notice', '公告'], ['match', '赛程'], ['result', '结果'], ['fee', '费用'], ['team', '队伍'], ['player', '名单'], ['data', '数据']];
  let body = '';
  if (adminSub === 'notice') body = adminNotices();
  else if (adminSub === 'match') body = adminMatches();
  else if (adminSub === 'result') body = adminResults();
  else if (adminSub === 'fee') body = adminFees();
  else if (adminSub === 'team') body = adminTeams();
  else if (adminSub === 'player') body = adminPlayers();
  else body = adminData();
  return `<div class="between" style="margin-bottom:10px"><div><b>数据维护</b><div class="small muted">修改后自动保存到服务器</div></div><button class="btn ghost small" data-act="logout">退出</button></div>
    <div class="seg">${subs.map(([k, v]) => `<button class="${adminSub === k ? 'active' : ''}" data-act="admin-sub" data-v="${k}">${v}</button>`).join('')}</div>${body}`;
}

function adminNotices() {
  return `<div class="card">
    <div class="field"><label>标题</label><input id="nTitle" placeholder="例如：决赛通知"></div>
    <div class="field"><label>内容</label><textarea id="nContent" placeholder="公告正文"></textarea></div>
    <div class="field-row">
      <div class="field"><label>置顶</label><select id="nPinned"><option value="0">否</option><option value="1">是</option></select></div>
      <div class="field" style="display:flex;align-items:flex-end"><button class="btn block" data-act="notice-add">发布公告</button></div>
    </div>
  </div>
  <div class="section-title">已发布公告</div>
  ${S.announcements.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(n => `
    <div class="card tight"><div class="between"><b>${esc(n.title)}</b><span class="row" style="gap:5px">
      <button class="btn ghost small" data-act="notice-edit" data-id="${esc(n.id)}">改</button>
      <button class="btn ghost small" data-act="notice-del" data-id="${esc(n.id)}">删</button></span></div>
      <div class="small muted" style="margin-top:5px">${esc(String(n.content).slice(0, 60))}${n.content.length > 60 ? '…' : ''}</div></div>`).join('')}`;
}

function adminMatches() {
  return `<div class="card">
    <div class="field-row">
      <div class="field"><label>日期</label><input id="mDate" type="date"></div>
      <div class="field"><label>上半场开始</label><input id="mHalf1" type="time" value="20:30"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>下半场开始</label><input id="mHalf2" type="time" value="21:30"></div>
      <div class="field"><label>赛制</label><input id="mFormat" value="7人制"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>主队</label><select id="mHome">${S.teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></div>
      <div class="field"><label>客队</label><select id="mAway">${S.teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></div>
    </div>
    <div class="field-row">
      <div class="field"><label>轮次</label><input id="mRound" type="number" value="1" min="1"></div>
      <div class="field"><label>场地</label><input id="mVenue" placeholder="待定"></div>
    </div>
    <button class="btn block" data-act="match-add">添加赛程</button>
  </div>
  <div class="section-title">赛程列表</div>
  ${S.matches.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).map(m => `
    <div class="card tight"><div class="between">
      <div><b>${fmtDate(m.date)} ${esc(m.time)}${m.endTime ? '-' + esc(m.endTime) : ''}</b> · ${esc(teamName(m.homeTeamId))} vs ${esc(teamName(m.awayTeamId))}<div class="tiny muted">第${m.round}轮 · ${esc(m.format || '7人制')} · ${esc(m.venue || '待定')} · ${m.status === 'finished' ? '已结束' : '未开赛'}</div></div>
      <span class="row" style="gap:5px"><button class="btn ghost small" data-act="match-edit" data-id="${esc(m.id)}">改</button><button class="btn ghost small" data-act="match-del" data-id="${esc(m.id)}">删</button></span>
    </div></div>`).join('')}`;
}

function adminResults() {
  return `<div class="card tight"><div class="small muted">点击「录入 / 修改」填写比分、进球、助攻与球员表现评分。</div></div>
  ${S.matches.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).map(m => `
    <div class="card tight"><div class="between">
      <div><b>${esc(teamName(m.homeTeamId))} ${m.status === 'finished' ? Number(m.homeScore) + ' : ' + Number(m.awayScore) : 'vs'} ${esc(teamName(m.awayTeamId))}</b>
        <div class="tiny muted">${fmtDate(m.date)} ${esc(m.time || '')}${m.endTime ? '-' + esc(m.endTime) : ''} · 第${m.round}轮 · ${esc(m.format || '7人制')}</div></div>
      <button class="btn small" data-act="match-result" data-id="${esc(m.id)}">${m.status === 'finished' ? '修改' : '录入'}</button>
    </div></div>`).join('')}`;
}

function adminFees() {
  return `<div class="card">
    <div class="field-row">
      <div class="field"><label>类型</label><select id="fType"><option value="expense">支出</option><option value="income">收入</option></select></div>
      <div class="field"><label>金额（元）</label><input id="fAmount" type="number" step="0.01" min="0" placeholder="0.00"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>日期</label><input id="fDate" type="date"></div>
      <div class="field"><label>分类</label><input id="fCategory" placeholder="场地费/饮水/报名费"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>经手人</label><input id="fPayer" placeholder="姓名"></div>
      <div class="field"><label>备注</label><input id="fNote" placeholder="选填"></div>
    </div>
    <button class="btn block" data-act="fee-add">保存记录</button>
  </div>`;
}

function adminTeams() {
  return `<div class="card tight"><div class="small muted">修改后自动保存，赛程、统计、名单里的队名会同步更新。颜色用于赛程卡片和榜单的队标。</div></div>
  ${S.teams.map(t => `<div class="card">
    <div class="team-head" style="margin-bottom:10px"><span class="team-dot" style="background:${esc(t.color)}"></span><b>${esc(t.name)}</b><span class="pill" style="margin-left:auto">${S.players.filter(p => p.teamId === t.id).length}人</span></div>
    <div class="field-row">
      <div class="field"><label>队名</label><input data-team-field="name" data-id="${esc(t.id)}" value="${esc(t.name)}"></div>
      <div class="field"><label>简称（表格显示）</label><input data-team-field="short" data-id="${esc(t.id)}" value="${esc(t.short || '')}" maxlength="4"></div>
    </div>
    <div class="field"><label>口号</label><input data-team-field="slogan" data-id="${esc(t.id)}" value="${esc(t.slogan || '')}"></div>
    <div class="field"><label>队标颜色</label><input type="color" data-team-field="color" data-id="${esc(t.id)}" value="${esc(t.color || '#c8423e')}" style="height:46px;padding:4px"></div>
  </div>`).join('')}`;
}

function adminPlayers() {
  const opts = id => S.teams.map(t => `<option value="${esc(t.id)}" ${t.id === id ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  return `<div class="card">
    <div class="field-row">
      <div class="field"><label>姓名</label><input id="pName" placeholder="球员姓名"></div>
      <div class="field"><label>位置</label><select id="pPos">${['前锋', '中场', '后卫', '门将'].map(x => `<option>${x}</option>`).join('')}</select></div>
    </div>
    <div class="field-row">
      <div class="field"><label>队伍</label><select id="pTeam">${opts(S.teams[0] && S.teams[0].id)}</select></div>
      <div class="field"><label>球衣号</label><input id="pNum" type="number" min="1" max="99"></div>
    </div>
    <button class="btn block" data-act="player-add">添加球员</button>
  </div>
  <div class="section-title">球员名单（可修改队伍 / 号码 / 备注）</div>
  <div class="card" style="overflow-x:auto"><table>
    <thead><tr><th>姓名</th><th>位置</th><th>队伍</th><th class="num">号码</th><th>备注</th><th></th></tr></thead>
    <tbody>${S.players.map(p => `<tr>
      <td><b>${esc(p.name)}</b></td><td>${esc(p.position)}</td>
      <td><select data-player-team="${esc(p.id)}" class="mini-select">${opts(p.teamId)}</select></td>
      <td class="num"><input data-player-num="${esc(p.id)}" type="number" min="1" max="99" value="${esc(p.number || '')}" class="mini-input"></td>
      <td><input data-player-note="${esc(p.id)}" value="${esc(p.note || '')}" placeholder="-" class="mini-input"></td>
      <td><button class="btn ghost small" data-act="player-del" data-id="${esc(p.id)}">删</button></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

function adminData() {
  return `<div class="card">
    <div class="section-title" style="margin-top:0">备份与恢复</div>
    <div class="small muted">导出全部赛事数据为 JSON 文件；恢复会用备份文件覆盖当前数据。</div>
    <div class="row" style="margin-top:12px;gap:8px">
      <button class="btn" data-act="export">导出备份</button>
      <button class="btn outline" data-act="import">导入备份</button>
      <input id="importFile" type="file" accept="application/json,.json" style="display:none">
    </div>
    <div class="divider"></div>
    <div class="section-title" style="margin-top:0">分享设置</div>
    <div class="small muted">填写公网地址后，首页二维码会指向该地址；留空则使用局域网地址。<b>推荐双击运行「一键公网分享.bat」自动获取并填写</b>。当前局域网地址：${esc(networkInfo && networkInfo.lanUrl || '未检测到')}${networkInfo && networkInfo.publicUrl ? `<br>当前公网地址：${esc(networkInfo.publicUrl)}` : ''}</div>
    <div class="field" style="margin-top:10px"><label>公网地址（可选）</label><input id="pubUrl" value="${esc((S.settings && S.settings.publicBaseUrl) || '')}" placeholder="https://你的域名或隧道地址"></div>
    <button class="btn outline small" data-act="settings-save">保存分享地址</button>
    <div class="divider"></div>
    <div class="between"><div><b>重置为初始分组</b><div class="small muted">清空所有录入的比分与费用，恢复抽签名单</div></div>
      <button class="btn danger small" data-act="reset">重置</button></div>
  </div>
  <div class="card"><div class="section-title" style="margin-top:0">当前数据概览</div>
    <div class="small">公告 ${S.announcements.length} 条 · 赛程 ${S.matches.length} 场 · 进球 ${S.events.filter(e => e.type === 'goal').length} 个 · 评分 ${S.performances.length} 条 · 费用 ${S.fees.length} 笔</div>
  </div>`;
}

/* ---------------- 弹窗 ---------------- */

function openModal(title, body, foot) {
  $modal.innerHTML = `<div class="modal-mask" data-mask="1">
    <div class="modal">
      <div class="modal-head"><div class="modal-title">${esc(title)}</div><button class="modal-close" data-act="close-modal">×</button></div>
      <div class="modal-body">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>
  </div>`;
}
function closeModal() { $modal.innerHTML = ''; }
function v(id) { const el = document.getElementById(id); return el ? el.value.trim() : ''; }

function openLogin() {
  openModal('管理员登录', `<div class="field"><label>管理口令</label><input id="loginCode" type="password" inputmode="numeric" placeholder="请输入口令"></div>`,
    `<button class="btn ghost" data-act="close-modal">取消</button><button class="btn" data-act="do-login">登录</button>`);
  setTimeout(() => document.getElementById('loginCode')?.focus(), 100);
}

function confirmModal(title, msg, action, id) {
  openModal(title, `<div style="font-size:14px">${esc(msg)}</div>`,
    `<button class="btn ghost" data-act="close-modal">取消</button><button class="btn danger" data-act="${action}" data-id="${esc(id || '')}">确认删除</button>`);
}

function matchDetailModal(id) {
  const m = S.matches.find(x => x.id === id);
  if (!m) return;
  const events = S.events.filter(e => e.matchId === id && e.type === 'goal');
  const perf = S.performances.filter(x => x.matchId === id);
  const done = m.status === 'finished';
  openModal(`${teamName(m.homeTeamId)} vs ${teamName(m.awayTeamId)}`, `
    <div class="row between"><span class="small muted">第${m.round}轮 · ${fmtDate(m.date)} ${weekday(m.date)} 20:30-22:30 · ${esc(m.format || '7人制')}</span><span class="pill ${done ? 'green' : ''}">${done ? `${Number(m.homeScore)} : ${Number(m.awayScore)}` : '未开赛'}</span></div>
    <div class="tiny muted" style="margin-top:6px">本场：上半场 ${esc(m.half1 || m.time || '20:30')} · 下半场 ${esc(m.half2 || '21:30')}（每半场30分钟）</div>
    <div class="divider"></div>
    <div class="section-title" style="margin-top:0">进球 / 助攻</div>
    ${events.length ? events.map(e => `<div class="between" style="padding:7px 0;border-bottom:1px solid var(--line)">
      <div><span class="pill red">${esc(e.minute || '?')}'</span> <b>${esc(player(e.playerId) ? player(e.playerId).name : '未知')}</b> <span class="tiny muted">${esc(teamName(e.teamId))}</span></div>
      <div class="small muted">${e.assisterId ? '助攻：' + esc(player(e.assisterId) ? player(e.assisterId).name : '-') : ''}</div>
    </div>`).join('') : '<div class="empty">暂无进球记录</div>'}
    <div class="section-title">球员表现评分</div>
    ${perf.length ? perf.slice().sort((a, b) => b.rating - a.rating).map(x => `<div class="between" style="padding:5px 0;border-bottom:1px solid var(--line)">
      <span>${esc(player(x.playerId) ? player(x.playerId).name : '未知')} <span class="tiny muted">${esc(teamName(x.teamId))}</span></span><b>${Number(x.rating).toFixed(1)}</b></div>`).join('') : '<div class="empty">暂无评分</div>'}
  `, isAdmin() ? `<button class="btn ghost" data-act="close-modal">关闭</button><button class="btn" data-act="match-result" data-id="${esc(id)}">录入 / 修改结果</button>` : `<button class="btn block" data-act="close-modal">关闭</button>`);
}

function playerOptions(teamId, selected) {
  return `<option value="">— 选择球员 —</option>` + S.players.filter(p => p.teamId === teamId)
    .sort((a, b) => a.number - b.number)
    .map(p => `<option value="${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.number || '')} ${esc(p.name)}</option>`).join('');
}

function goalRowHtml(matchId, teamId, ev) {
  const m = S.matches.find(x => x.id === matchId);
  const hId = m ? m.homeTeamId : '';
  const aId = m ? m.awayTeamId : '';
  const tid = ev && ev.teamId ? ev.teamId : teamId || hId;
  return `<div class="event-row">
    <input class="g-minute" type="number" min="1" max="130" placeholder="分钟" value="${ev ? esc(ev.minute || '') : ''}">
    <select class="g-team" data-match-teams="${esc(hId)}|${esc(aId)}">${S.teams.filter(t => t.id === hId || t.id === aId).map(t => `<option value="${esc(t.id)}" ${t.id === tid ? 'selected' : ''}>${esc(t.short || t.name)}</option>`).join('')}</select>
    <select class="g-player">${playerOptions(tid, ev && ev.playerId)}</select>
    <select class="g-assist">${playerOptions(tid, ev && ev.assisterId)}</select>
  </div>`;
}

function matchResultModal(id) {
  const m = S.matches.find(x => x.id === id);
  if (!m) return;
  const events = S.events.filter(e => e.matchId === id && e.type === 'goal');
  const perf = S.performances.filter(x => x.matchId === id);
  const perfMap = Object.fromEntries(perf.map(x => [x.playerId, x.rating]));
  const roster = S.players.filter(p => p.teamId === m.homeTeamId || p.teamId === m.awayTeamId);
  openModal('录入比赛结果', `
    <div class="field-row">
      <div class="field"><label>${esc(teamName(m.homeTeamId))} 进球</label><input id="rHome" type="number" min="0" max="99" value="${m.homeScore == null ? '' : Number(m.homeScore)}"></div>
      <div class="field"><label>${esc(teamName(m.awayTeamId))} 进球</label><input id="rAway" type="number" min="0" max="99" value="${m.awayScore == null ? '' : Number(m.awayScore)}"></div>
    </div>
    <div class="section-title" style="margin-top:4px">进球与助攻 <button class="btn ghost small" data-act="goal-add" style="margin-left:auto">＋ 添加</button></div>
    <div class="small muted" style="margin-bottom:8px">每行：分钟 / 球队 / 进球球员 / 助攻球员（可空）</div>
    <div id="goalRows">${events.map(e => goalRowHtml(id, null, e)).join('')}</div>
    <div class="section-title">球员表现评分（1-10）</div>
    <div id="rateRows">${roster.map(p => `<div class="rate-row" data-pid="${esc(p.id)}" data-tid="${esc(p.teamId)}">
      <div><b>${esc(p.name)}</b> <span class="tiny muted">${esc(p.position)} · ${esc(teamName(p.teamId))}</span></div>
      <input type="number" min="1" max="10" step="0.5" value="${perfMap[p.id] != null ? perfMap[p.id] : 6}">
    </div>`).join('')}</div>
    <div class="field" style="margin-top:14px"><label>比赛备注（选填）</label><input id="rNote" value="${esc(m.note || '')}" placeholder="例如：友谊赛 / 场地情况"></div>
  `, `<button class="btn ghost" data-act="close-modal">取消</button><button class="btn" data-act="result-save" data-id="${esc(id)}">保存结果</button>`);
}

function noticeEditModal(id) {
  const n = S.announcements.find(x => x.id === id);
  if (!n) return;
  openModal('编辑公告', `
    <div class="field"><label>标题</label><input id="enTitle" value="${esc(n.title)}"></div>
    <div class="field"><label>内容</label><textarea id="enContent">${esc(n.content)}</textarea></div>
    <div class="field"><label>置顶</label><select id="enPinned"><option value="0" ${!n.pinned ? 'selected' : ''}>否</option><option value="1" ${n.pinned ? 'selected' : ''}>是</option></select></div>
  `, `<button class="btn ghost" data-act="close-modal">取消</button><button class="btn" data-act="notice-save" data-id="${esc(id)}">保存</button>`);
}

function matchEditModal(id) {
  const m = S.matches.find(x => x.id === id);
  if (!m) return;
  const opts = sel => S.teams.map(t => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  openModal('编辑赛程', `
    <div class="field-row">
      <div class="field"><label>日期</label><input id="emDate" type="date" value="${esc(m.date)}"></div>
      <div class="field"><label>上半场开始</label><input id="emHalf1" type="time" value="${esc(m.half1 || m.time || '')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>下半场开始</label><input id="emHalf2" type="time" value="${esc(m.half2 || '')}"></div>
      <div class="field"><label>赛制</label><input id="emFormat" value="${esc(m.format || '7人制')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>主队</label><select id="emHome">${opts(m.homeTeamId)}</select></div>
      <div class="field"><label>客队</label><select id="emAway">${opts(m.awayTeamId)}</select></div>
    </div>
    <div class="field-row">
      <div class="field"><label>轮次</label><input id="emRound" type="number" min="1" value="${esc(m.round || 1)}"></div>
      <div class="field"><label>场地</label><input id="emVenue" value="${esc(m.venue || '')}"></div>
    </div>
  `, `<button class="btn ghost" data-act="close-modal">取消</button><button class="btn" data-act="match-save" data-id="${esc(id)}">保存</button>`);
}

/* ---------------- 事件处理 ---------------- */

document.addEventListener('click', async e => {
  const tab = e.target.closest('.tab');
  if (tab) { page = tab.dataset.page; render(); return; }
  if (e.target.dataset.mask === '1') { closeModal(); return; }

  const row = e.target.closest('[data-row-match]');
  if (row && !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.target.tagName)) {
    document.querySelectorAll('.sched-sheet-table tr').forEach(r => r.classList.remove('active-row'));
    document.querySelectorAll('.match-card').forEach(c => { c.style.outline = ''; });
    row.classList.add('active-row');
    const card = document.querySelector(`.match-card[data-match="${row.dataset.rowMatch}"]`);
    if (card) {
      card.style.outline = '2px solid var(--brand)';
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return;
  }

  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  const id = btn.dataset.id;

  switch (act) {
    case 'close-modal': closeModal(); break;
    case 'sched-filter': schedFilter = btn.dataset.v; render(); break;
    case 'stats-sub': statsSub = btn.dataset.v; render(); break;
    case 'fee-filter': feeFilter = btn.dataset.v; render(); break;
    case 'admin-sub': adminSub = btn.dataset.v; render(); break;
    case 'match-detail': matchDetailModal(id); break;
    case 'match-result': matchResultModal(id); break;
    case 'quick-result': {
      const m = S.matches.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
        .find(x => x.status !== 'finished');
      if (m) matchResultModal(m.id); else toast('所有比赛已录入结果');
      break;
    }
    case 'media-page': case 'media-page-top':
      page = 'media'; render();
      setTimeout(() => document.getElementById('mediaTitle')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
      break;
    case 'copy-share': {
      const text = shareUrl();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
        else {
          const ta = document.createElement('textarea');
          ta.value = text; document.body.appendChild(ta); ta.select();
          document.execCommand('copy'); ta.remove();
        }
        toast('地址已复制');
      } catch (_) { toast('复制失败，请长按地址手动复制'); }
      break;
    }
    case 'settings-save': {
      S.settings = S.settings || {};
      S.settings.publicBaseUrl = v('pubUrl').replace(/\/$/, '');
      if (await save()) { toast('分享地址已保存'); render(); }
      break;
    }
    case 'media-submit': {
      const type = v('mediaType');
      const title = v('mediaTitle') || (type === 'link' ? '外部视频' : '精彩瞬间');
      const caption = v('mediaCaption');
      const file = document.getElementById('mediaFile').files[0];
      if (type === 'link') {
        const url = v('mediaUrl');
        if (!/^https?:\/\//i.test(url)) return toast('请填写完整的视频网址');
        S.media = S.media || [];
        S.media.unshift({ id: uid('md'), type: 'link', title, caption, url, createdAt: new Date().toISOString() });
        if (await save()) { toast('已添加'); render(); }
      } else {
        if (!file) return toast(type === 'image' ? '请选择图片' : '请选择视频文件');
        if (file.size > 300 * 1024 * 1024) return toast('单个文件不能超过300MB，请先压缩视频');
        const box = document.getElementById('uploadProgress');
        const bar = document.getElementById('uploadBar');
        const txt = document.getElementById('uploadText');
        const pct = document.getElementById('uploadPercent');
        box.style.display = '';
        btn.disabled = true;
        try {
          if (file.size > 100 * 1024 * 1024) toast('文件较大，上传需要一点时间');
          const up = await uploadLargeFile(file, (ratio, i, total) => {
            const p = Math.round(ratio * 100);
            bar.style.width = p + '%';
            pct.textContent = p + '%';
            txt.textContent = `上传中 ${i}/${total} 片`;
          });
          S.media = S.media || [];
          S.media.unshift({ id: uid('md'), type: type === 'video' ? 'video' : 'image', title, caption,
            url: up.url, size: up.size, createdAt: new Date().toISOString() });
          if (await save()) { toast('已添加到精彩时刻'); render(); }
        } catch (err) { toast('上传失败：' + err.message); }
        finally { btn.disabled = false; box.style.display = 'none'; }
      }
      break;
    }
    case 'media-del': confirmModal('删除内容', '确认从精彩时刻移除这条内容？', 'do-media-del', id); break;
    case 'do-media-del':
      S.media = (S.media || []).filter(x => x.id !== id);
      if (await save()) { closeModal(); toast('已删除'); render(); }
      break;

    case 'login': {
      const code = v('adminCode');
      try {
        const r = await api('/api/login', { method: 'POST', body: JSON.stringify({ code }) });
        adminToken = r.token;
        sessionStorage.setItem('lz_admin', adminToken);
        adminSub = 'notice';
        toast('已进入管理模式');
        render();
      } catch (err) { toast(err.message); }
      break;
    }
    case 'do-login': {
      try {
        const r = await api('/api/login', { method: 'POST', body: JSON.stringify({ code: v('loginCode') }) });
        adminToken = r.token;
        sessionStorage.setItem('lz_admin', adminToken);
        closeModal();
        toast('已进入管理模式');
        render();
      } catch (err) { toast(err.message); }
      break;
    }
    case 'logout':
      adminToken = ''; sessionStorage.removeItem('lz_admin'); toast('已退出管理'); render(); break;

    case 'notice-add': {
      const title = v('nTitle'), content = v('nContent');
      if (!title || !content) return toast('请填写标题和内容');
      S.announcements.unshift({ id: uid('a'), title, content, pinned: v('nPinned') === '1', createdAt: new Date().toISOString() });
      if (await save()) { toast('公告已发布'); render(); }
      break;
    }
    case 'notice-edit': noticeEditModal(id); break;
    case 'notice-save': {
      const n = S.announcements.find(x => x.id === id);
      if (!n) return;
      n.title = v('enTitle') || n.title; n.content = v('enContent'); n.pinned = v('enPinned') === '1';
      if (await save()) { closeModal(); toast('公告已更新'); render(); }
      break;
    }
    case 'notice-del': confirmModal('删除公告', '删除后不可恢复，确认删除这条公告？', 'do-notice-del', id); break;
    case 'do-notice-del':
      S.announcements = S.announcements.filter(x => x.id !== id);
      if (await save()) { closeModal(); toast('已删除'); render(); }
      break;

    case 'match-add': {
      const date = v('mDate'), home = v('mHome'), away = v('mAway');
      if (!date || home === away) return toast(home === away ? '主客队不能相同' : '请选择日期');
      const h1 = v('mHalf1') || '20:30', h2 = v('mHalf2') || '21:30';
      S.matches.push({ id: uid('m'), round: Number(v('mRound') || 1), date, time: h1,
        endTime: '22:30', half1: h1, half2: h2, halfMinutes: 30, format: v('mFormat') || '7人制',
        homeTeamId: home, awayTeamId: away, venue: v('mVenue') || '待定', status: 'scheduled', homeScore: null, awayScore: null,
        note: '7人制双循环 · 20:30-22:30' });
      if (await save()) { toast('赛程已添加'); render(); }
      break;
    }
    case 'match-edit': matchEditModal(id); break;
    case 'match-save': {
      const m = S.matches.find(x => x.id === id);
      if (!m) return;
      const home = v('emHome'), away = v('emAway');
      if (home === away) return toast('主客队不能相同');
      Object.assign(m, { date: v('emDate') || m.date, time: v('emHalf1'), half1: v('emHalf1'),
        half2: v('emHalf2'), endTime: '22:30', format: v('emFormat') || '7人制',
        homeTeamId: home, awayTeamId: away,
        round: Number(v('emRound') || 1), venue: v('emVenue') || '待定' });
      if (await save()) { closeModal(); toast('赛程已更新'); render(); }
      break;
    }
    case 'match-del': confirmModal('删除赛程', '该场比赛的进球、助攻与评分也会一并删除，不可恢复。', 'do-match-del', id); break;
    case 'do-match-del': {
      S.matches = S.matches.filter(x => x.id !== id);
      S.events = S.events.filter(x => x.matchId !== id);
      S.performances = S.performances.filter(x => x.matchId !== id);
      if (await save()) { closeModal(); toast('已删除'); render(); }
      break;
    }

    case 'goal-add': {
      const box = document.getElementById('goalRows');
      const mid = btn.closest('.modal').querySelector('[data-act="result-save"]').dataset.id;
      const div = document.createElement('div');
      div.innerHTML = goalRowHtml(mid, null, null);
      box.appendChild(div.firstElementChild);
      break;
    }
    case 'result-save': {
      const m = S.matches.find(x => x.id === id);
      if (!m) return;
      const hs = v('rHome'), as = v('rAway');
      if (hs === '' || as === '') return toast('请填写双方进球数（没有进球填 0）');
      const events = [];
      document.querySelectorAll('#goalRows .event-row').forEach(row => {
        const pid = row.querySelector('.g-player').value;
        if (!pid) return;
        events.push({ id: uid('e'), matchId: id, type: 'goal', teamId: row.querySelector('.g-team').value,
          playerId: pid, assisterId: row.querySelector('.g-assist').value || '', minute: row.querySelector('.g-minute').value || '' });
      });
      const performances = [];
      document.querySelectorAll('#rateRows .rate-row').forEach(row => {
        const rating = Number(row.querySelector('input').value);
        if (!rating || rating < 1 || rating > 10) return;
        performances.push({ id: uid('pf'), matchId: id, playerId: row.dataset.pid, teamId: row.dataset.tid, rating });
      });
      m.homeScore = Number(hs); m.awayScore = Number(as); m.status = 'finished'; m.note = v('rNote');
      S.events = S.events.filter(x => x.matchId !== id).concat(events);
      S.performances = S.performances.filter(x => x.matchId !== id).concat(performances);
      if (await save()) { closeModal(); toast('比赛结果已保存'); render(); }
      break;
    }

    case 'fee-add': {
      const amt = Number(v('fAmount'));
      if (!amt || amt <= 0) return toast('请填写有效金额');
      S.fees.unshift({ id: uid('f'), date: v('fDate') || new Date().toISOString().slice(0, 10),
        type: v('fType'), category: v('fCategory') || '未分类', amount: amt, payer: v('fPayer'), note: v('fNote') });
      if (await save()) { toast('费用已记录'); render(); }
      break;
    }
    case 'fee-del': confirmModal('删除记录', '确认删除这笔费用记录？', 'do-fee-del', id); break;
    case 'do-fee-del':
      S.fees = S.fees.filter(x => x.id !== id);
      if (await save()) { closeModal(); toast('已删除'); render(); }
      break;

    case 'player-add': {
      const name = v('pName');
      if (!name) return toast('请填写姓名');
      S.players.push({ id: uid('p'), name, nickname: '', position: v('pPos'), teamId: v('pTeam'),
        number: Number(v('pNum') || 0) || '', participation: '娱乐交流', availability: '', note: '' });
      if (await save()) { toast('球员已添加'); render(); }
      break;
    }
    case 'player-del': confirmModal('删除球员', '确认从名单中移除该球员？其已录入的数据会保留。', 'do-player-del', id); break;
    case 'do-player-del':
      S.players = S.players.filter(x => x.id !== id);
      if (await save()) { closeModal(); toast('已移除'); render(); }
      break;

    case 'export': {
      const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `贺岁杯数据备份_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      break;
    }
    case 'import': document.getElementById('importFile').click(); break;
    case 'reset': confirmModal('重置数据', '这会清空所有比分、进球、评分和费用记录，恢复到初始抽签名单，且不可撤销。', 'do-reset'); break;
    case 'do-reset': {
      try {
        await api('/api/reset', { method: 'POST', body: JSON.stringify({ confirm: '确认重置' }) });
        await load(); closeModal(); toast('已恢复初始数据');
      } catch (err) { toast(err.message); }
      break;
    }
  }
});

document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'mediaType') {
    const isLink = t.value === 'link';
    const u = document.getElementById('mediaUrlField');
    const f = document.getElementById('mediaFileField');
    if (u) u.style.display = isLink ? '' : 'none';
    if (f) f.style.display = isLink ? 'none' : '';
    return;
  }
  if (t.id === 'importFile' && t.files && t.files[0]) {
    try {
      const text = await readFileText(t.files[0]);
      const data = JSON.parse(text);
      if (!Array.isArray(data.teams) || !Array.isArray(data.players) || !Array.isArray(data.matches)) throw new Error('备份文件格式不正确');
      S = data;
      if (await save()) { toast('备份已恢复'); render(); }
    } catch (err) { toast('导入失败：' + err.message); }
    t.value = '';
    return;
  }
  if (t.classList.contains('g-team')) {
    const ids = t.dataset.matchTeams.split('|');
    const tid = t.value;
    const row = t.closest('.event-row');
    const fill = sel => {
      sel.innerHTML = playerOptions(tid, '');
    };
    fill(row.querySelector('.g-player')); fill(row.querySelector('.g-assist'));
    return;
  }
  const teamField = t.getAttribute('data-team-field');
  if (teamField) {
    const tm = S.teams.find(x => x.id === t.getAttribute('data-id'));
    if (!tm) return;
    tm[teamField] = t.value;
    if (await save()) { toast('球队信息已更新'); render(true); }
    return;
  }
  const key = ['player-team', 'player-num', 'player-note'].find(k => t.getAttribute('data-' + k) !== null);
  if (key) {
    const p = S.players.find(x => x.id === t.getAttribute('data-' + key));
    if (!p) return;
    if (key === 'player-team') p.teamId = t.value;
    else if (key === 'player-num') p.number = Number(t.value) || '';
    else p.note = t.value;
    await save();
    toast('名单已更新');
  }
});

document.getElementById('refreshBtn').addEventListener('click', async () => {
  await load(); toast('数据已刷新');
});

load().catch(err => {
  $app.innerHTML = `<div class="card"><div class="hero-title">加载失败</div><div class="small muted" style="margin-top:8px">${esc(err.message)}<br>请确认服务已启动后刷新页面。</div></div>`;
});
