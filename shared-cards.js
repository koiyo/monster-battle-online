// 「みんなのカード」共有プール
// - プレイヤーが作成したカードをサーバーに公開し、他のプレイヤーが閲覧・取り込みできる。
// - カード定義は必ず game.sanitizeCard() を通す。不正なカードは受け付けない。
// - 認証はないため、ブラウザが localStorage に保持する所有トークン（ランダム文字列）で
//   「自分の公開カード」を簡易判定する。サーバーにはトークンそのものではなく
//   SHA-256 ハッシュだけを保存する。削除は所有トークンが一致したときだけ可能。
// - 保存はメモリ＋JSONファイル。Render無料枠では再起動・再デプロイでファイルが
//   消える可能性があるため、共有プールは消えることがある（README参照）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const game = require('./game');

const MAX_SHARED_TOTAL = 200;   // 共有プール全体の上限
const MAX_SHARED_PER_OWNER = 30; // 1人（所有トークン）あたりの上限

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function cleanAuthor(raw) {
  const s = typeof raw === 'string' ? raw.trim().slice(0, 12) : '';
  return s || '名無しプレイヤー';
}
function validToken(t) {
  return typeof t === 'string' && /^[a-zA-Z0-9_-]{16,128}$/.test(t);
}

class SharedCardPool {
  constructor(opts = {}) {
    this.maxTotal = opts.maxTotal || MAX_SHARED_TOTAL;
    this.maxPerOwner = opts.maxPerOwner || MAX_SHARED_PER_OWNER;
    this.file = opts.file || null;
    this.entries = new Map(); // shareId -> entry
    if (this.file) this.load();
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(data)) return;
      for (const e of data) {
        if (!e || typeof e.shareId !== 'string' || typeof e.ownerHash !== 'string') continue;
        const card = game.sanitizeCard(e.card, 'shared');
        if (!card) continue;
        this.entries.set(e.shareId, {
          shareId: e.shareId,
          author: cleanAuthor(e.author),
          card,
          sourceId: typeof e.sourceId === 'string' ? e.sourceId.slice(0, 64) : '',
          ownerHash: e.ownerHash,
          createdAt: e.createdAt || Date.now(),
          updatedAt: e.updatedAt || e.createdAt || Date.now(),
        });
        if (this.entries.size >= this.maxTotal) break;
      }
    } catch (err) { /* ファイルが無い／壊れている場合は空で開始 */ }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...this.entries.values()]));
      fs.renameSync(tmp, this.file);
    } catch (err) { /* 保存失敗でもメモリ上では動作を続ける */ }
  }

  // 公開用の一覧（所有トークンのハッシュは含めない。mine フラグだけ付ける）
  list(ownerToken) {
    const oh = validToken(ownerToken) ? hashToken(ownerToken) : null;
    return [...this.entries.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(e => ({
        shareId: e.shareId,
        author: e.author,
        card: e.card,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        mine: !!oh && e.ownerHash === oh,
      }));
  }

  // カードを公開する。同じ所有者の同じカード（sourceId一致 or 内容一致）は上書き更新。
  publish({ author, ownerToken, sourceId, card } = {}) {
    if (!validToken(ownerToken)) return { error: '所有トークンが不正です' };
    if (sourceId === game.TOKEN_ID) return { error: 'トークンは公開できません' };
    const clean = game.sanitizeCard(card, 'shared');
    if (!clean) return { error: 'カードデータが不正です（名前と種類が必要です）' };
    const ownerHash = hashToken(ownerToken);
    const sid = typeof sourceId === 'string' ? sourceId.slice(0, 64) : '';
    const contentKey = JSON.stringify(clean);
    let existing = null;
    for (const e of this.entries.values()) {
      if (e.ownerHash !== ownerHash) continue;
      if ((sid && e.sourceId === sid) || JSON.stringify(e.card) === contentKey) { existing = e; break; }
    }
    if (existing) {
      existing.author = cleanAuthor(author);
      existing.card = clean;
      if (sid) existing.sourceId = sid;
      existing.updatedAt = Date.now();
      this.save();
      return { ok: true, updated: true, shareId: existing.shareId };
    }
    const mineCount = [...this.entries.values()].filter(e => e.ownerHash === ownerHash).length;
    if (mineCount >= this.maxPerOwner) {
      return { error: `公開できるカードは1人${this.maxPerOwner}枚までです。不要な公開カードを削除してください` };
    }
    if (this.entries.size >= this.maxTotal) {
      return { error: `みんなのカードは上限（${this.maxTotal}枚）に達しています` };
    }
    const shareId = crypto.randomUUID();
    const now = Date.now();
    this.entries.set(shareId, {
      shareId, author: cleanAuthor(author), card: clean, sourceId: sid,
      ownerHash, createdAt: now, updatedAt: now,
    });
    this.save();
    return { ok: true, updated: false, shareId };
  }

  remove({ shareId, ownerToken } = {}) {
    if (!validToken(ownerToken)) return { error: '所有トークンが不正です' };
    const e = this.entries.get(shareId);
    if (!e) return { error: 'そのカードは見つかりません' };
    if (e.ownerHash !== hashToken(ownerToken)) return { error: '自分の公開カードだけ削除できます' };
    this.entries.delete(shareId);
    this.save();
    return { ok: true };
  }
}

module.exports = { SharedCardPool, MAX_SHARED_TOTAL, MAX_SHARED_PER_OWNER };
