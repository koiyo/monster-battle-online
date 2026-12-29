// 謎メンツ144枚 全カード効果監査テスト
// 実行: npm run test:audit （test:nazo にも含まれる）
// 各カードを実際にプレイ／トリガー発動させ、効果結果がテキスト通りか検証する。
// 結果表は test/nazoments-audit-results.md に書き出す。
const fs = require('fs');
const path = require('path');
const game = require('../game');
const nazo = require('../public/nazoments-cards');

let failures = 0, passes = 0;
const results = {}; // id -> [{label, ok, extra}]
function check(label, cond, extra = '') {
  if (!cond) console.log(`❌ ${label}${extra ? ' — ' + extra : ''}`);
  if (cond) passes++; else failures++;
  return !!cond;
}
function cardCheck(id, label, cond, extra = '') {
  const ok = check(`${nazo.CARDS[id].name}：${label}`, cond, extra);
  (results[id] = results[id] || []).push({ label, ok, extra: ok ? '' : extra });
  return ok;
}
const ids = Object.keys(nazo.CARDS);

// 乱数を決定的にする（ランダム効果の再現性のため）
let seed = 123456789;
Math.random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

let uidSeq = 500000;
function setup() {
  seed = 123456789;
  const deck = [];
  for (const id of ids.slice(0, 10)) deck.push(id, id, id);
  const lo = game.resolveLoadout({ cards: JSON.parse(JSON.stringify(nazo.CARDS)), deck });
  const g = game.newGame('A', lo);
  game.startGame(g, 'B', lo, 0);
  g.turnCount = 2; // 先攻1ターン目の攻撃禁止を回避
  for (const p of g.players) {
    p.field = []; p.hand = []; p.discard = []; p.fieldCard = null; p.delayed = [];
    p.hp = 20; p.maxhp = 20; p.energy = 20; p.maxEnergy = 20;
    p.shield = false; p.playLimit = null; p.playsThisTurn = 0;
    p.attackedThisTurn = false; p.attackedLastTurn = false;
    p.deck = Array.from({ length: 20 }, () => ({ uid: uidSeq++, defId: 'nz_blue_shinkai' }));
  }
  g.pendingChoice = null; g.pendingQueue = [];
  return g;
}
const me = (g) => g.players[0];
const foe = (g) => g.players[1];
function setDeck(g, pi, n, defId = 'nz_blue_shinkai') {
  g.players[pi].deck = Array.from({ length: n }, () => ({ uid: uidSeq++, defId }));
}
function put(g, pi, defId, opts = {}) {
  const p = g.players[pi];
  const def = p.cards[defId];
  const f = { uid: uidSeq++, defId, atk: def.atk, hp: def.hp, maxHp: def.hp,
    sick: false, attacked: false, granted: [], revivesUsed: 0, attacksUsed: 0,
    tapped: false, tempAtk: 0, tempHp: 0, ...opts };
  if (opts.hp != null && opts.maxHp == null) f.maxHp = Math.max(def.hp, opts.hp);
  p.field.push(f);
  return f;
}
function handCard(g, pi, defId) {
  const c = { uid: uidSeq++, defId };
  g.players[pi].hand.push(c);
  return c;
}
// 手札の先頭（または指定index）のカードをプレイする
function play(g, pi, target = null, handIndex = 0) {
  return game.playCard(g, pi, handIndex, target);
}
function playId(g, id, target = null) {
  me(g).hand = [{ uid: uidSeq++, defId: id }];
  return play(g, 0, target);
}
function resolve(g, pi, index, uids) { return game.resolveChoice(g, pi, index, uids); }
// 選択待ちを汎用的に解決する（ブロックしない／対象は先頭から必要数／天使は山札墓地）
function resolvePending(g) {
  let guard = 0;
  while (g.pendingChoice && guard++ < 30) {
    const pc = g.pendingChoice;
    const p = g.players[pc.pi], q = g.players[1 - pc.pi];
    if (pc.kind === 'block') {
      const ward = p.field.find(f => f.hp > 0 && !f.tapped && p.cards[f.defId].ward && !p.cards[f.defId].cantBlock);
      resolve(g, pc.pi, 0, pc.mustBlock && ward ? [ward.uid] : []);
    } else if (pc.kind === 'targetFx') {
      let pool = pc.side === 'own' ? p.field : pc.side === 'any' ? [...p.field, ...q.field] : q.field;
      pool = pool.filter(f => f.hp > 0);
      if (pc.atkAtMost != null) pool = pool.filter(f => game.effAtk(g, p.field.includes(f) ? pc.pi : 1 - pc.pi, f) <= pc.atkAtMost);
      if (pc.costAtMost != null) pool = pool.filter(f => (p.field.includes(f) ? p : q).cards[f.defId].cost <= pc.costAtMost);
      if (pc.excludeUid != null) pool = pool.filter(f => f.uid !== pc.excludeUid);
      const want = pc.fx && pc.fx.exactOrZero != null ? pc.fx.exactOrZero : Math.max(pc.min || 0, 1);
      const n = Math.min(want, pool.length);
      const r = resolve(g, pc.pi, 0, pool.slice(0, n).map(f => f.uid));
      if (r.error) { check(`選択待ち解決(${pc.kind})`, false, r.error); break; }
    } else if (pc.kind === 'dmgChoiceFoe') {
      const t = q.field.find(f => f.hp > 0);
      resolve(g, pc.pi, 0, t ? [t.uid] : []);
    } else if (pc.kind === 'returnToDeck' || pc.kind === 'discardFromHand') {
      resolve(g, pc.pi, 0, p.hand.slice(0, Math.min(pc.n || 1, p.hand.length)).map(c => c.uid));
    } else if (pc.kind === 'tenshi') {
      resolve(g, pc.pi, 0, null);
    } else {
      check(`未知の選択種別 ${pc.kind}`, false);
      break;
    }
  }
}
function attackLeader(g, pi, f, blockerUid = null) {
  const r = game.attack(g, pi, f.uid, { type: 'leader' });
  if (!r.error && g.pendingChoice && g.pendingChoice.kind === 'block') {
    resolve(g, 1 - pi, 0, blockerUid != null ? [blockerUid] : []);
  }
  return r;
}
function attackFollower(g, pi, f, t) {
  return game.attack(g, pi, f.uid, { type: 'follower', uid: t.uid });
}
function kill(g, f) { f.hp = 0; game._internal.resolveDeaths(g); }
function fieldNames(g, pi) {
  return g.players[pi].field.map(f => g.players[pi].cards[f.defId].name);
}
function handNames(g, pi) {
  return g.players[pi].hand.map(c => g.players[pi].cards[c.defId].name);
}
// 自分のターン終了→相手ターン→自分のターン開始まで進める（選択待ちは汎用解決）
function roundTrip(g) {
  resolvePending(g);
  game.endTurn(g, 0);
  resolvePending(g);
  if (g.phase === 'playing' && g.turn === 1) { game.endTurn(g, 1); resolvePending(g); }
}

// ===== 全体：sanitize往復・効果説明 =====
{
  const canon = (o) => Array.isArray(o) ? o.map(canon)
    : (o && typeof o === 'object')
      ? Object.fromEntries(Object.keys(o).sort()
          .filter(k => o[k] !== false && o[k] !== null && k !== 'needsTarget')
          .map(k => [k, canon(o[k])])) : o;
  for (const id of ids) {
    const src = JSON.parse(JSON.stringify(nazo.CARDS[id]));
    const clean = game.sanitizeCard(JSON.parse(JSON.stringify(src)), id);
    cardCheck(id, 'sanitize往復で効果が消えない',
      !!clean && JSON.stringify(canon(clean)) === JSON.stringify(canon(src)));
    const desc = game.describeCard(clean);
    const hasFx = src.type !== 'follower' || src.fanfare || src.lastwords || src.onAttack ||
      src.onAllyAttack || src.onBlock || src.onCombatWin || src.onTurnStart || src.onTurnEnd ||
      src.ward || src.rush || src.rushVsFollower || src.unblockable || src.attackUntapped ||
      src.cantBlock || src.cantAttackFollower || src.combatImmune || src.doubleAttack ||
      src.returnEndTurn || src.revive || src.costReduceByMaxEnergy || src.atkByDeck || src.auraOppTurnBuff;
    cardCheck(id, '効果説明が生成される', !hasFx || desc.length >= 2, desc.join(' / '));
  }
}

// ===== 赤 =====
{
  const g = setup();
  const r = playId(g, 'nz_red_ashigaru');
  const f = me(g).field[0];
  cardCheck('nz_red_ashigaru', 'スピードアタッカー：出たターンに攻撃できる',
    !r.error && f && f.sick === false && attackLeader(g, 0, f).error == null && foe(g).hp === 19);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_red_shuriken', { side: 'leader' });
  cardCheck('nz_red_shuriken', '相手リーダーに1ダメージ', foe(g).hp === 19);
  const g2 = setup();
  const t2 = put(g2, 1, 'nz_white_queen');
  playId(g2, 'nz_red_shuriken', { side: 'foe', uid: t2.uid });
  cardCheck('nz_red_shuriken', '相手モンスター1体に1ダメージ', t2.hp === 6 && foe(g2).hp === 20);
  void t;
}
{
  const g = setup();
  playId(g, 'nz_red_taisho');
  cardCheck('nz_red_taisho', '足軽を1体出す（疾走つき）',
    fieldNames(g, 0).includes('足軽') && me(g).field.find(f => me(g).cards[f.defId].name === '足軽').sick === false);
}
{
  const g = setup();
  playId(g, 'nz_red_nomin');
  const f = me(g).field[0];
  const t = put(g, 1, 'nz_red_ashigaru'); // アンタップ 1/1
  const r = attackFollower(g, 0, f, t);
  cardCheck('nz_red_nomin', '出たターンにアンタップのモンスターも攻撃でき、戦闘時攻撃+1（2+1で倒す）',
    !r.error && !foe(g).field.includes(t));
  const g2 = setup();
  playId(g2, 'nz_red_nomin');
  const f2 = me(g2).field[0];
  const r2 = attackLeader(g2, 0, f2);
  cardCheck('nz_red_nomin', '出たターンはリーダーを攻撃できない（召喚酔い）', !!r2.error);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_pawn');
  playId(g, 'nz_red_yumitori', { side: 'foe', uid: t.uid });
  cardCheck('nz_red_yumitori', '登場時に選んだ相手1体に2ダメージ', t.hp === 5 && t2.hp === 2);
}
{
  const g = setup();
  playId(g, 'nz_red_ranpa');
  cardCheck('nz_red_ranpa', '登場時に手裏剣を手札に加える', handNames(g, 0).includes('手裏剣'));
}
{
  const g = setup();
  const f = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_red_genso', { side: 'own', uid: f.uid });
  const buffed = f.atk === 5;
  game.endTurn(g, 0);
  cardCheck('nz_red_genso', 'このターン自分のモンスター1体に攻撃+4（ターン終了で戻る）', buffed && f.atk === 1);
}
{
  const g = setup();
  playId(g, 'nz_red_suppa');
  cardCheck('nz_red_suppa', '登場時に流言を手札に加える', handNames(g, 0).includes('流言'));
}
{
  const g = setup();
  playId(g, 'nz_red_hinawa', { side: 'leader' });
  cardCheck('nz_red_hinawa', 'リーダー対象で3ダメージ', foe(g).hp === 17);
  const g2 = setup();
  const t = put(g2, 1, 'nz_white_queen');
  playId(g2, 'nz_red_hinawa', { side: 'foe', uid: t.uid });
  cardCheck('nz_red_hinawa', 'モンスター対象で+2され5ダメージ', t.hp === 2);
}
{
  const g = setup();
  const choryo = put(g, 0, 'nz_red_choryo');
  const ally = put(g, 0, 'nz_red_ashigaru');
  setDeck(g, 0, 10);
  attackLeader(g, 0, ally);
  cardCheck('nz_red_choryo', '味方の攻撃時に1枚ドロー', me(g).hand.length === 1 && me(g).deck.length === 9);
  const g2 = setup();
  const c2 = put(g2, 0, 'nz_red_choryo');
  attackLeader(g2, 0, c2);
  cardCheck('nz_red_choryo', '自身の攻撃ではドローしない（味方の攻撃時）', me(g2).hand.length === 0);
  void choryo;
}
{
  const g = setup();
  const t1 = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_king');
  const t3 = put(g, 1, 'nz_white_pawn');
  playId(g, 'nz_red_ryugen');
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  resolve(g, 0, 0, [t1.uid, t2.uid]);
  cardCheck('nz_red_ryugen', '相手2体を選んでタップし、このターン攻撃-3',
    pending && t1.tapped && t2.tapped && !t3.tapped && t1.atk === 1 && t2.atk === 2);
  game.endTurn(g, 0);
  cardCheck('nz_red_ryugen', '攻撃-3はこのターンだけ', t1.atk === 4 && t2.atk === 5);
}
{
  const g = setup();
  playId(g, 'nz_red_dokugan');
  const f = me(g).field[0];
  const t = put(g, 1, 'nz_red_ashigaru'); t.tapped = true;
  const rBad = attackFollower(g, 0, f, t);
  attackLeader(g, 0, f);
  const after1 = foe(g).hp;
  attackLeader(g, 0, f);
  cardCheck('nz_red_dokugan', '疾走・戦闘時+2・2回攻撃・モンスター攻撃不可',
    !!rBad.error && after1 === 15 && foe(g).hp === 8);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_white_king', { hp: 3, maxHp: 5 });
  playId(g, 'nz_red_sekigahara');
  attackLeader(g, 0, f);
  cardCheck('nz_red_sekigahara', '付与：戦闘時永続+2/+0（攻撃5→7）', f.atk === 7 && foe(g).hp === 13);
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_white_king', { hp: 3, maxHp: 5 });
  playId(g2, 'nz_red_sekigahara');
  const t = put(g2, 1, 'nz_red_ashigaru'); t.tapped = true;
  attackFollower(g2, 0, f2, t);
  cardCheck('nz_red_sekigahara', '付与：戦闘勝利時に体力1回復', f2.hp === 4 && !foe(g2).field.includes(t));
}
{
  const g = setup();
  const f = put(g, 0, 'nz_red_togoku');
  const big = put(g, 1, 'nz_green_haoh');
  g.turn = 1;
  attackLeader(g, 1, big, f.uid);
  cardCheck('nz_red_togoku', '戦闘では体力が0にならない（1残る）', me(g).field.includes(f) && f.hp === 1);
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_red_togoku', { hp: 2 });
  playId(g2, 'nz_red_hinawa', { side: 'leader' }); // 味方には当たらない
  const foeHand = [{ uid: uidSeq++, defId: 'nz_red_hinawa' }];
  g2.turn = 1; foe(g2).hand = foeHand; foe(g2).energy = 20;
  game.playCard(g2, 1, 0, { side: 'foe', uid: f2.uid });
  cardCheck('nz_red_togoku', '効果ダメージでは破壊される', !me(g2).field.includes(f2));
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen', { hp: 10, maxHp: 10 });
  playId(g, 'nz_red_hinomoto');
  cardCheck('nz_red_hinomoto', '登場時に相手モンスターへ2ダメージ×3回ランダム', t.hp === 4);
}
{
  const g = setup();
  playId(g, 'nz_red_hanzo');
  const f = me(g).field[0];
  const ward = put(g, 1, 'nz_white_pawn');
  const r = attackFollower(g, 0, f, ward);
  const killed = !foe(g).field.includes(ward);
  game.endTurn(g, 0);
  cardCheck('nz_red_hanzo', '疾走・アンタップ攻撃可・ターン終了時に手札に戻る',
    !r.error && killed && !me(g).field.includes(f) && handNames(g, 0).includes('忍者・服部半蔵'));
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru'); a.sick = true;
  me(g).hand = [{ uid: uidSeq++, defId: 'nz_red_furinkazan' }];
  play(g, 0, { choices: [0, 1] });
  cardCheck('nz_red_furinkazan', '選択：味方全体スピードアタッカー＋農民兵3体',
    a.sick === false && fieldNames(g, 0).filter(n => n === '農民兵').length === 3);
  const g2 = setup();
  const t = put(g2, 1, 'nz_white_queen', { hp: 12, maxHp: 12 });
  const own = put(g2, 0, 'nz_red_ashigaru');
  me(g2).hand = [{ uid: uidSeq++, defId: 'nz_red_furinkazan' }];
  play(g2, 0, { choices: [2, 3] });
  cardCheck('nz_red_furinkazan', '選択：相手に3ダメージ×3＋味方全体+1/+2（攻撃不可）',
    t.hp === 3 && own.atk === 2 && own.hp === 3 && own.tapped === true);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_red_boshin');
  const drew = me(g).hand.length === 3;
  const t = put(g, 1, 'nz_white_queen', { hp: 12, maxHp: 12 });
  kill(g, me(g).field[0]);
  cardCheck('nz_red_boshin', '登場時3ドロー／死亡時相手に2ダメージ×3回ランダム', drew && t.hp === 6);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_red_gunshin', { hp: 4, maxHp: 7 });
  const t = put(g, 1, 'nz_red_ashigaru'); t.tapped = true;
  attackFollower(g, 0, f, t);
  cardCheck('nz_red_gunshin', '戦闘勝利時に体力2回復しアンタップ（再攻撃可）',
    f.hp === 6 && f.tapped === false && f.attacked === false);
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_red_gunshin', { hp: 4, maxHp: 7 });
  const atk = put(g2, 1, 'nz_red_ashigaru');
  g2.turn = 1;
  attackLeader(g2, 1, atk, f2.uid); // 軍神でブロックして勝つ
  cardCheck('nz_red_gunshin', 'ブロックで戦闘勝利しても回復・アンタップする',
    !foe(g2).field.includes(atk) && f2.hp === 5 && f2.tapped === false); // 1ダメージ受けて2回復
}
{
  const g = setup();
  playId(g, 'nz_red_dairokuten');
  const f = me(g).field[0];
  const added = handNames(g, 0).filter(n => n === '火縄銃').length === 3;
  const t = put(g, 1, 'nz_white_queen'); t.tapped = true;
  f.sick = false; f.hp = 4;
  attackFollower(g, 0, f, t);
  cardCheck('nz_red_dairokuten', '登場時火縄銃3枚／戦闘時+3と相手-0/-3／勝利時3回復',
    added && !foe(g).field.includes(t) && f.hp === 6); // 回復3だが最大体力6で上限
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_red_dairokuten', { hp: 6, maxHp: 9 });
  const atk = put(g2, 1, 'nz_white_king');
  g2.turn = 1;
  attackLeader(g2, 1, atk, f2.uid); // ブロック：戦闘時+3/-0/-3が効くか
  cardCheck('nz_red_dairokuten', 'ブロック時も戦闘時効果（+3/-0/-3）が発動する',
    !foe(g2).field.includes(atk) && f2.hp === 4); // 5受けて3回復
}

// ===== 青 =====
{
  const g = setup();
  const f = put(g, 0, 'nz_blue_yachiyo');
  const atk = put(g, 1, 'nz_red_ashigaru');
  g.turn = 1;
  attackLeader(g, 1, atk, f.uid);
  cardCheck('nz_blue_yachiyo', '防御時（ブロック時）に1枚ドロー', me(g).hand.length === 1);
}
{
  const g = setup();
  setDeck(g, 0, 5);
  playId(g, 'nz_blue_shinkai');
  cardCheck('nz_blue_shinkai', '1枚ドロー', me(g).hand.length === 1 && me(g).deck.length === 4);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_blue_narashino');
  setDeck(g, 0, 10);
  attackLeader(g, 0, f);
  cardCheck('nz_blue_narashino', '攻撃時、山札偶数ならこのターン攻撃+2', foe(g).hp === 16 && f.atk === 4);
  game.endTurn(g, 0);
  cardCheck('nz_blue_narashino', '攻撃+2はこのターンだけ', f.atk === 2);
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_blue_narashino');
  setDeck(g2, 0, 9);
  attackLeader(g2, 0, f2);
  cardCheck('nz_blue_narashino', '山札奇数なら攻撃+2しない', foe(g2).hp === 18);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_suiryu');
  const drew = me(g).hand.length === 3 && g.pendingChoice && g.pendingChoice.kind === 'returnToDeck';
  resolvePending(g);
  cardCheck('nz_blue_suiryu', '3枚ドロー後、手札2枚を山札に戻す',
    drew && me(g).hand.length === 1 && me(g).deck.length === 9);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_yamanagashi');
  const f = me(g).field[0];
  const fanfareOk = f.atk === 4 && me(g).hand.length === 1;
  f.sick = false;
  attackLeader(g, 0, f);
  cardCheck('nz_blue_yamanagashi', '登場時偶数で攻撃+2と1ドロー／攻撃時1ドロー',
    fanfareOk && me(g).hand.length === 2);
  const g2 = setup();
  setDeck(g2, 0, 9);
  playId(g2, 'nz_blue_yamanagashi');
  cardCheck('nz_blue_yamanagashi', '登場時、山札奇数なら効果なし',
    me(g2).field[0].atk === 2 && me(g2).hand.length === 0);
}
{
  const g = setup();
  setDeck(g, 0, 5);
  playId(g, 'nz_blue_nodharma');
  const f = me(g).field[0];
  const afterFanfare = me(g).deck.length === 6 && me(g).deck.some(c => me(g).cards[c.defId].name === '心海');
  f.sick = false;
  attackLeader(g, 0, f);
  cardCheck('nz_blue_nodharma', '登場時・攻撃時に心海を山札に加える',
    afterFanfare && me(g).deck.length === 7);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_waltz');
  cardCheck('nz_blue_waltz', '山札偶数なら2枚ドロー', me(g).hand.length === 2);
  const g2 = setup();
  setDeck(g2, 0, 9);
  playId(g2, 'nz_blue_waltz');
  cardCheck('nz_blue_waltz', '山札奇数ならさらに1枚（計3枚）ドロー', me(g2).hand.length === 3);
}
{
  const g = setup();
  setDeck(g, 0, 5);
  playId(g, 'nz_blue_ichihara');
  cardCheck('nz_blue_ichihara', '登場時にノーマルCを2枚山札に追加',
    me(g).deck.length === 7 && me(g).deck.filter(c => me(g).cards[c.defId].name === 'ノーマルC').length === 2);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_blue_naritai');
  handCard(g, 0, 'nz_blue_shinkai');
  attackLeader(g, 0, f);
  cardCheck('nz_blue_naritai', '攻撃時に手札1枚捨てて永続攻撃+1',
    me(g).hand.length === 0 && f.atk === 3 && foe(g).hp === 17);
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_blue_naritai');
  attackLeader(g2, 0, f2);
  cardCheck('nz_blue_naritai', '手札がなければ攻撃+1しない', f2.atk === 2);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_toriyame');
  cardCheck('nz_blue_toriyame', '相手全体2ダメージ（偶数では追加なし）', t.hp === 5);
  const g2 = setup();
  const t2 = put(g2, 1, 'nz_white_queen');
  setDeck(g2, 0, 9);
  playId(g2, 'nz_blue_toriyame');
  cardCheck('nz_blue_toriyame', '山札奇数ならさらに全体1ダメージ', t2.hp === 4);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_cassie');
  const drew = me(g).hand.length === 1;
  const t = put(g, 1, 'nz_white_king'); // 攻撃5（対象外）
  const t2 = put(g, 1, 'nz_red_ashigaru'); // 攻撃1（対象）
  roundTrip(g); // 自分のターン開始時トリガー（選択は汎用解決＝先頭の対象）
  cardCheck('nz_blue_cassie', '登場時1ドロー／ターン開始時に攻撃4以下を山札に戻せる',
    drew && foe(g).field.includes(t) && !foe(g).field.includes(t2) &&
    foe(g).deck.some(c => c.defId === 'nz_red_ashigaru'));
}
{
  const g = setup();
  const t4 = put(g, 1, 'nz_blue_superc'); // コスト4
  const t7 = put(g, 1, 'nz_blue_ultrac'); // コスト7
  setDeck(g, 0, 10);
  const rBad = playId(g, 'nz_blue_kaisei', { side: 'foe', uid: t7.uid });
  me(g).hand = [{ uid: uidSeq++, defId: 'nz_blue_kaisei' }];
  play(g, 0, { side: 'foe', uid: t4.uid });
  cardCheck('nz_blue_kaisei', '山札偶数ではコスト4以下だけ山札に戻せる',
    !!rBad.error && !foe(g).field.includes(t4) && foe(g).field.includes(t7));
  const g2 = setup();
  const u7 = put(g2, 1, 'nz_blue_ultrac');
  setDeck(g2, 0, 9);
  playId(g2, 'nz_blue_kaisei', { side: 'foe', uid: u7.uid });
  cardCheck('nz_blue_kaisei', '山札奇数ではコスト7以下を山札に戻せる', !foe(g2).field.includes(u7));
}
{
  const g = setup();
  me(g).deck = [{ uid: uidSeq++, defId: 'nz_yellow_odorou' }, { uid: uidSeq++, defId: 'nz_blue_shinkai' }];
  playId(g, 'nz_blue_matsudrone');
  const f = me(g).field[0];
  const got4 = handNames(g, 0).includes('踊ろうぜ');
  me(g).deck = [{ uid: uidSeq++, defId: 'nz_red_hinomoto' }, { uid: uidSeq++, defId: 'nz_blue_shinkai' }];
  f.sick = false;
  attackLeader(g, 0, f);
  cardCheck('nz_blue_matsudrone', '登場時偶数でコスト4／攻撃時偶数でコスト7を山札から取る',
    got4 && handNames(g, 0).includes('日ノ本一の兵'));
  const g2 = setup();
  me(g2).deck = [{ uid: uidSeq++, defId: 'nz_yellow_odorou' }];
  playId(g2, 'nz_blue_matsudrone');
  cardCheck('nz_blue_matsudrone', '山札奇数ではサーチしない', me(g2).hand.length === 0);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_red_ashigaru');
  handCard(g, 0, 'nz_blue_shinkai'); handCard(g, 0, 'nz_blue_shinkai');
  me(g).hand.unshift({ uid: uidSeq++, defId: 'nz_blue_ichikawine' });
  const discardUids = me(g).hand.slice(1).map(c => c.uid);
  play(g, 0, { discardUids });
  cardCheck('nz_blue_ichikawine', '登場時に捨てた枚数だけ味方にランダム+1/+2',
    me(g).hand.length === 0 && own.atk + me(g).field[1].atk >= 1 + 2 + 2);
}
{
  const g2 = setup();
  const own2 = put(g2, 0, 'nz_white_queen', { hp: 20, maxHp: 20 });
  setDeck(g2, 0, 9);
  playId(g2, 'nz_blue_niwaka');
  cardCheck('nz_blue_niwaka', '山札奇数：20→ダメージ12→回復4で12', own2.hp === 12);
  const g3 = setup();
  const own3 = put(g3, 0, 'nz_white_queen', { hp: 20, maxHp: 20 });
  setDeck(g3, 0, 10);
  playId(g3, 'nz_blue_niwaka');
  cardCheck('nz_blue_niwaka', '山札偶数では回復しない', own3.hp === 8);
}
{
  const g = setup();
  setDeck(g, 0, 9);
  playId(g, 'nz_blue_nashi');
  cardCheck('nz_blue_nashi', '登場時、山札奇数なら自身破壊', me(g).field.length === 0);
  const g2 = setup();
  setDeck(g2, 0, 10);
  const own = put(g2, 0, 'nz_white_queen');
  const t = put(g2, 1, 'nz_white_queen');
  playId(g2, 'nz_blue_nashi');
  const f = me(g2).field.find(x => me(g2).cards[x.defId].name === '梨の妖精');
  kill(g2, f);
  cardCheck('nz_blue_nashi', '死亡時、山札偶数なら相手だけに4ダメージ', own.hp === 7 && t.hp === 3);
  const g3 = setup();
  setDeck(g3, 0, 10);
  const own3 = put(g3, 0, 'nz_white_queen');
  const t3 = put(g3, 1, 'nz_white_queen');
  playId(g3, 'nz_blue_nashi');
  const f3 = me(g3).field.find(x => me(g3).cards[x.defId].name === '梨の妖精');
  setDeck(g3, 0, 9);
  kill(g3, f3);
  cardCheck('nz_blue_nashi', '死亡時、山札奇数なら場の全員に4ダメージ', own3.hp === 3 && t3.hp === 3);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_blue_nodharma'); // コスト3
  me(g).deck = [{ uid: uidSeq++, defId: 'nz_red_genso' }, { uid: uidSeq++, defId: 'nz_red_yumitori' }];
  playId(g, 'nz_blue_daiko', { side: 'own', uid: own.uid });
  cardCheck('nz_blue_daiko', '戻したカードと同じコストのモンスターを場に出す（スペルは出さない）',
    fieldNames(g, 0).includes('海道一の弓取') && me(g).deck.some(c => c.defId === 'nz_blue_nodharma'));
}
{
  const g = setup();
  playId(g, 'nz_blue_seishun');
  const placed = !!me(g).fieldCard;
  handCard(g, 0, 'nz_blue_shinkai'); handCard(g, 0, 'nz_blue_shinkai'); // 手札2枚
  const t = put(g, 1, 'nz_red_ashigaru'); // 攻撃1
  const t2 = put(g, 1, 'nz_white_king'); // 攻撃5
  roundTrip(g); // ターン開始：ドローで手札3枚、攻撃3以下が対象
  cardCheck('nz_blue_seishun', 'フィールド：ターン開始時に手札枚数以下の攻撃力の相手を山札に戻す',
    placed && !foe(g).field.includes(t) && foe(g).field.includes(t2));
}
{
  const g = setup();
  setDeck(g, 0, 14); // 5ドロー後9枚（奇数）
  const t = put(g, 1, 'nz_white_king'); // コスト5（手札5枚以下）
  playId(g, 'nz_blue_umiyurei');
  const drew = me(g).hand.length === 5;
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [t.uid]);
  cardCheck('nz_blue_umiyurei', '5ドロー後、山札奇数なら手札枚数以下のコストの相手を山札に戻せる',
    drew && pending && !foe(g).field.includes(t));
  const g2 = setup();
  setDeck(g2, 0, 15); // 5ドロー後10枚（偶数）
  put(g2, 1, 'nz_red_ashigaru');
  playId(g2, 'nz_blue_umiyurei');
  cardCheck('nz_blue_umiyurei', 'ドロー後の山札が偶数なら戻す効果なし',
    me(g2).hand.length === 5 && !g2.pendingChoice && foe(g2).field.length === 1);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_thousand');
  const f = me(g).field[0];
  const buffed = f.atk === 10 && f.hp === 10;
  me(g).deck = [{ uid: uidSeq++, defId: 'nz_blue_thousand' }, { uid: uidSeq++, defId: 'nz_blue_shinkai' }];
  f.sick = false;
  attackLeader(g, 0, f);
  const summoned = fieldNames(g, 0).filter(n => n === 'サウザンドリーブス').length === 2;
  const added = me(g).deck.some(c => me(g).cards[c.defId].name === 'サウザンドリーブス');
  const addedCard = me(g).deck.find(c => me(g).cards[c.defId].name === 'サウザンドリーブス');
  const addedDef = addedCard && me(g).cards[addedCard.defId];
  cardCheck('nz_blue_thousand', '登場時偶数で+4/+4／攻撃時偶数で山札から出し1枚加える',
    buffed && summoned && added);
  cardCheck('nz_blue_thousand', '山札に加えたコピーにも効果がある（登場時+4/+4）',
    !!addedDef && !!addedDef.fanfare && !!addedDef.onAttack);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  setDeck(g, 0, 9);
  playId(g, 'nz_blue_normalc', { side: 'foe', uid: t.uid });
  cardCheck('nz_blue_normalc', '場のモンスター1体に1ダメージ／奇数でスーパーCを山札に加える',
    t.hp === 6 && me(g).deck.some(c => me(g).cards[c.defId].name === 'スーパーＣ'));
  const g2 = setup();
  const own = put(g2, 0, 'nz_white_queen');
  setDeck(g2, 0, 10);
  playId(g2, 'nz_blue_normalc', { side: 'own', uid: own.uid });
  cardCheck('nz_blue_normalc', '自分のモンスターも対象にできる／偶数では加えない',
    own.hp === 6 && !me(g2).deck.some(c => me(g2).cards[c.defId].name === 'スーパーＣ'));
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_superc', { side: 'foe', uid: t.uid });
  const f = me(g).field[0];
  const ok1 = t.hp === 3 && me(g).deck.some(c => me(g).cards[c.defId].name === 'ウルトラＣ');
  f.sick = false;
  attackLeader(g, 0, f);
  cardCheck('nz_blue_superc', '登場時相手1体に4ダメージ＋偶数でウルトラC追加／攻撃時1ドロー',
    ok1 && me(g).hand.length === 1);
}
{
  const g = setup();
  const t1 = put(g, 1, 'nz_red_ashigaru');
  const t2 = put(g, 1, 'nz_white_pawn');
  const t3 = put(g, 1, 'nz_white_king');
  setDeck(g, 0, 10);
  playId(g, 'nz_blue_ultrac');
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [t1.uid, t2.uid, t3.uid]);
  const bounced = foe(g).field.length === 0;
  const f = me(g).field[0];
  setDeck(g, 0, 10);
  f.sick = false;
  attackLeader(g, 0, f);
  cardCheck('nz_blue_ultrac', '登場時偶数で相手3体を山札に戻す／攻撃時偶数で味方に+2/+2×3回',
    pending && bounced && f.atk === 11 && f.hp === 13);
  const g2 = setup();
  put(g2, 1, 'nz_red_ashigaru');
  setDeck(g2, 0, 9);
  playId(g2, 'nz_blue_ultrac');
  cardCheck('nz_blue_ultrac', '山札奇数では登場時効果なし', !g2.pendingChoice && foe(g2).field.length === 1);
}

// ===== 黄 =====
{
  const g = setup();
  const own = put(g, 0, 'nz_red_ashigaru');
  const f = put(g, 0, 'nz_yellow_hirutobi');
  kill(g, f);
  cardCheck('nz_yellow_hirutobi', '死亡時にランダムな自分のモンスターを+1/+1', own.atk === 2 && own.hp === 2);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_pawn');
  playId(g, 'nz_yellow_shisohan', { side: 'foe', uid: t.uid });
  cardCheck('nz_yellow_shisohan', '登場時に相手一体を0/-1', t.atk === 1 && t.hp === 1 && t.maxHp === 1);
}
{
  const g = setup();
  playId(g, 'nz_yellow_nautilus');
  cardCheck('nz_yellow_nautilus', '登場時に昼鳶を出す', fieldNames(g, 0).includes('昼鳶'));
}
{
  const g = setup();
  const f = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_yellow_tsuki', { side: 'own', uid: f.uid });
  cardCheck('nz_yellow_tsuki', '味方一体を+2/0', f.atk === 3 && f.hp === 1);
}
{
  const g = setup();
  playId(g, 'nz_yellow_replicant');
  const f = me(g).field[0];
  f.sick = false;
  attackLeader(g, 0, f);
  const copies = me(g).field.filter(x => me(g).cards[x.defId].name === 'レプリカント');
  cardCheck('nz_yellow_replicant', '攻撃時にレプリカントを出す', copies.length === 2);
  const copy = copies.find(x => x !== f);
  copy.sick = false; copy.attacked = false; copy.tapped = false;
  attackLeader(g, 0, copy);
  cardCheck('nz_yellow_replicant', '出てきたレプリカントも攻撃時に増える',
    me(g).field.filter(x => me(g).cards[x.defId].name === 'レプリカント').length === 3);
}
{
  const g = setup();
  put(g, 0, 'nz_red_ashigaru'); put(g, 0, 'nz_red_ashigaru');
  const t = put(g, 1, 'nz_white_king');
  playId(g, 'nz_yellow_cattleya', { side: 'foe', uid: t.uid });
  cardCheck('nz_yellow_cattleya', '自分のモンスター3体以上で相手一体を-2/0', t.atk === 3);
  const g2 = setup();
  const t2 = put(g2, 1, 'nz_white_king');
  playId(g2, 'nz_yellow_cattleya', { side: 'foe', uid: t2.uid });
  cardCheck('nz_yellow_cattleya', '2体以下では効果なし', t2.atk === 5);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_red_ashigaru');
  setDeck(g, 0, 10);
  playId(g, 'nz_yellow_aruku', { side: 'own', uid: own.uid });
  cardCheck('nz_yellow_aruku', '2枚ドローと一体に0/+1の両方発動',
    me(g).hand.length === 2 && own.hp === 2 && own.maxHp === 2);
  const g2 = setup();
  setDeck(g2, 0, 10);
  const r = playId(g2, 'nz_yellow_aruku');
  cardCheck('nz_yellow_aruku', '対象がいなくてもドローだけ発動', !r.error && me(g2).hand.length === 2);
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru');
  const b = put(g, 0, 'nz_white_pawn');
  playId(g, 'nz_yellow_odorou');
  cardCheck('nz_yellow_odorou', '自分のモンスター全て+1/+1', a.atk === 2 && a.hp === 2 && b.atk === 2 && b.hp === 3);
}
{
  const g = setup();
  playId(g, 'nz_yellow_haruhisagi');
  const token = me(g).field.find(f => me(g).cards[f.defId].name === '春のトークン');
  const ok = !!token && token.atk === 2 && token.hp === 2;
  kill(g, token);
  cardCheck('nz_yellow_haruhisagi', '登場時に2/2死亡時1ドローのトークンを出す', ok && me(g).hand.length === 1);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_yellow_kazehami', { side: 'foe', uid: t.uid });
  cardCheck('nz_yellow_kazehami', '相手一体を0/-3', t.atk === 4 && t.hp === 4 && t.maxHp === 4);
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru'); a.sick = true; a.tapped = true; a.attacked = true;
  playId(g, 'nz_yellow_matasaburo');
  const r = attackLeader(g, 0, a);
  cardCheck('nz_yellow_matasaburo', '登場時に他の自分のモンスターをすぐ攻撃できるようにする',
    !r.error && foe(g).hp === 19);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  setDeck(g, 0, 10);
  playId(g, 'nz_yellow_shayo', { side: 'foe', uid: t.uid });
  cardCheck('nz_yellow_shayo', '1枚ドローと相手一体の体力を1にする両方発動',
    me(g).hand.length === 1 && t.hp === 1);
  const g2 = setup();
  setDeck(g2, 0, 10);
  const r = playId(g2, 'nz_yellow_shayo');
  cardCheck('nz_yellow_shayo', '対象がいなくてもドローだけ発動', !r.error && me(g2).hand.length === 1);
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru');
  const b = put(g, 0, 'nz_red_ashigaru');
  const c = put(g, 0, 'nz_red_ashigaru');
  const keep = put(g, 0, 'nz_white_king');
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_yellow_bakudanma');
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [a.uid, b.uid, c.uid]);
  cardCheck('nz_yellow_bakudanma', '味方3体を選んで破壊したら相手全体を破壊',
    pending && me(g).field.includes(keep) && foe(g).field.length === 0);
  const g2 = setup();
  put(g2, 0, 'nz_red_ashigaru'); put(g2, 0, 'nz_red_ashigaru');
  const t2 = put(g2, 1, 'nz_white_queen');
  playId(g2, 'nz_yellow_bakudanma');
  cardCheck('nz_yellow_bakudanma', '味方が3体未満では効果なし', !g2.pendingChoice && foe(g2).field.includes(t2));
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_yellow_amy');
  const f = me(g).field.find(x => me(g).cards[x.defId].name === 'エイミー');
  cardCheck('nz_yellow_amy', '登場時に他の自分の全てのモンスターに+2/+2（自身は対象外）',
    a.atk === 3 && a.hp === 3 && f.atk === 3 && f.hp === 3);
}
{
  const g = setup();
  put(g, 0, 'nz_red_ashigaru'); put(g, 0, 'nz_red_ashigaru');
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_yellow_elma', { side: 'foe', uid: t.uid });
  cardCheck('nz_yellow_elma', '3体以上で相手モンスター一体に3ダメージ', t.hp === 4);
  const g2 = setup();
  put(g2, 0, 'nz_red_ashigaru'); put(g2, 0, 'nz_red_ashigaru');
  playId(g2, 'nz_yellow_elma', { side: 'leader' });
  cardCheck('nz_yellow_elma', '3体以上で相手リーダーにも3ダメージを選べる', foe(g2).hp === 17);
  const g3 = setup();
  playId(g3, 'nz_yellow_elma', { side: 'leader' });
  cardCheck('nz_yellow_elma', '2体以下ではダメージなし', foe(g3).hp === 20);
}
{
  const g = setup();
  playId(g, 'nz_yellow_makenu');
  const placed = !!me(g).fieldCard;
  const t = put(g, 1, 'nz_white_queen', { hp: 3 });
  const own = put(g, 0, 'nz_white_queen', { hp: 1 });
  t.hp = 1;
  game._internal.resolveDeaths(g);
  cardCheck('nz_yellow_makenu', 'フィールド：相手モンスターが体力1になったら破壊（自分は対象外）',
    placed && !foe(g).field.includes(t) && me(g).field.includes(own));
}
{
  const g = setup();
  const f = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_yellow_tomin', { side: 'own', uid: f.uid });
  cardCheck('nz_yellow_tomin', '自分のモンスター一体をタップし+4/+4',
    f.tapped === true && f.atk === 5 && f.hp === 5);
}
{
  const g = setup();
  playId(g, 'nz_yellow_juntomei');
  const f = me(g).field[0];
  put(g, 1, 'nz_white_pawn'); // 守護がいてもブロックされない
  const r = attackLeader(g, 0, f);
  cardCheck('nz_yellow_juntomei', 'ブロックされず、出てすぐ攻撃できる',
    !r.error && foe(g).hp === 15 && !g.pendingChoice);
}
{
  const g = setup();
  playId(g, 'nz_yellow_bremen');
  const tokens = me(g).field.filter(f => me(g).cards[f.defId].name === 'ブレーメンの仲間');
  cardCheck('nz_yellow_bremen', '登場時に1/2トークンをフィールドいっぱいに出す',
    me(g).field.length === 5 && tokens.length === 4 && tokens.every(f => f.atk === 1 && f.hp === 2));
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  const own = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_yellow_goto');
  const goto = me(g).field.find(f => me(g).cards[f.defId].name === '強盗');
  const hanataba = me(g).field.find(f => me(g).cards[f.defId].name === '花束');
  const ok = !!goto && !!hanataba && goto.atk === 3 && goto.hp === 4;
  kill(g, goto);
  const hpSet = t.hp === 1;
  kill(g, hanataba);
  cardCheck('nz_yellow_goto', '強盗と花束を出す／死亡時効果（相手体力1・味方+3/+4）',
    ok && hpSet && own.atk === 4 && own.hp === 5);
}
{
  const g = setup();
  playId(g, 'nz_yellow_dainidan');
  const placed = !!me(g).fieldCard;
  playId(g, 'nz_red_ashigaru');
  const f = me(g).field[0];
  cardCheck('nz_yellow_dainidan', 'フィールド：自分のモンスターが出たら自分のモンスターに+1/+1',
    placed && f.atk === 2 && f.hp === 2);
}

// ===== 緑 =====
{
  const g = setup();
  me(g).energy = 5; me(g).maxEnergy = 5;
  playId(g, 'nz_green_kodai_tairyoku');
  cardCheck('nz_green_kodai_tairyoku', '使用済みのマナを1つ得る（最大+1）',
    me(g).maxEnergy === 6 && me(g).energy === 3); // コスト3支払い後 2+1
}
{
  const g = setup();
  me(g).energy = 10; me(g).maxEnergy = 10;
  setDeck(g, 0, 5);
  playId(g, 'nz_green_kashikoi');
  cardCheck('nz_green_kashikoi', '登場時にマナ1つ得て1枚引く',
    me(g).maxEnergy === 11 && me(g).hand.length === 1);
}
{
  const g = setup();
  put(g, 0, 'nz_red_ashigaru');
  put(g, 1, 'nz_white_queen'); put(g, 1, 'nz_white_pawn');
  playId(g, 'nz_green_haoh');
  cardCheck('nz_green_haoh', '登場時にこのモンスター以外すべて破壊',
    me(g).field.length === 1 && foe(g).field.length === 0);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_green_kodai_hoko');
  cardCheck('nz_green_kodai_hoko', 'カードを3枚引く', me(g).hand.length === 3);
}
{
  const g = setup();
  me(g).maxEnergy = 12; me(g).energy = 8;
  const cost = game.effCost(me(g), { uid: 1, defId: 'nz_green_uminaru' });
  const r = playId(g, 'nz_green_uminaru');
  cardCheck('nz_green_uminaru', 'コストはマナ1つにつき1減る（20-12=8）',
    cost === 8 && !r.error && me(g).energy === 0);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_green_kodai_ikari');
  cardCheck('nz_green_kodai_ikari', '相手すべて（リーダーとモンスター）に3ダメージ',
    foe(g).hp === 17 && t.hp === 4);
}
{
  const g = setup();
  me(g).maxEnergy = 10; me(g).energy = 10;
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_green_nagusuru', { side: 'foe', uid: t.uid });
  cardCheck('nz_green_nagusuru', '登場時にマナ1つ破壊し相手1体破壊',
    me(g).maxEnergy === 9 && !foe(g).field.includes(t));
}
{
  const g = setup();
  me(g).maxEnergy = 11; me(g).energy = 20;
  playId(g, 'nz_green_taitei');
  cardCheck('nz_green_taitei', '登場時にマナ半分（5）破壊し同ダメージを相手リーダーへ',
    me(g).maxEnergy === 6 && foe(g).hp === 15);
}
{
  const g = setup();
  me(g).maxEnergy = 10; me(g).energy = 10;
  const t = put(g, 1, 'nz_white_queen', { hp: 10, maxHp: 10 });
  playId(g, 'nz_green_kodai_kizu');
  cardCheck('nz_green_kodai_kizu', 'マナ1つ破壊し相手にランダム3ダメージ×2',
    me(g).maxEnergy === 9 && t.hp === 4);
}
{
  const g = setup();
  me(g).maxEnergy = 10; me(g).energy = 10; me(g).hp = 15;
  playId(g, 'nz_green_kodai_kyusoku');
  cardCheck('nz_green_kodai_kyusoku', 'マナ2つ得てリーダー3回復',
    me(g).maxEnergy === 12 && me(g).hp === 18);
}
{
  const g = setup();
  playId(g, 'nz_green_nagaki');
  const f = me(g).field[0];
  cardCheck('nz_green_nagaki', 'バニラ7/8として出る', f.atk === 7 && f.hp === 8);
}
{
  const g = setup();
  playId(g, 'nz_green_zoshoku');
  game.endTurn(g, 0);
  const copies = me(g).field.filter(f => me(g).cards[f.defId].name === '増殖する爪');
  cardCheck('nz_green_zoshoku', '自分のターン終了時に増殖する爪を1体出す', copies.length === 2);
  game.endTurn(g, 1); // 自分のターン開始
  game.endTurn(g, 0); // 次の自分のターン終了：2体とも増殖
  cardCheck('nz_green_zoshoku', '出てきた爪もターン終了時に増殖する',
    me(g).field.filter(f => me(g).cards[f.defId].name === '増殖する爪').length === 4);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_green_tsurugi_yama');
  const t = put(g, 1, 'nz_white_king');
  const t2 = put(g, 1, 'nz_red_ashigaru');
  attackLeader(g, 0, f);
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [t.uid]);
  resolvePending(g); // ブロック選択（しない）
  cardCheck('nz_green_tsurugi_yama', '攻撃時に相手1体を選んで-2/-2（ブロック選択より先）',
    pending && t.atk === 3 && t.hp === 3 && t2.atk === 1 && foe(g).hp === 16);
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_green_tsurugi_yama');
  const atk = put(g2, 1, 'nz_white_king'); // 5/5
  g2.turn = 1;
  game.attack(g2, 1, atk.uid, { type: 'leader' });
  resolve(g2, 0, 0, [f2.uid]); // 剣なる山でブロック
  const pending2 = g2.pendingChoice && g2.pendingChoice.kind === 'targetFx';
  if (pending2) resolve(g2, 0, 0, [atk.uid]);
  cardCheck('nz_green_tsurugi_yama', '防御時も戦闘前に-2/-2（攻撃3で受ける）',
    pending2 && atk.atk === 3 && f2.hp === 3 && !foe(g2).field.includes(atk));
}
{
  const g = setup();
  const f = put(g, 0, 'nz_green_tate_yari');
  const t = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_pawn');
  kill(g, f);
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [t.uid]);
  cardCheck('nz_green_tate_yari', '死亡時に相手1体を選んで破壊（守護持ち）',
    pending && !foe(g).field.includes(t) && foe(g).field.includes(t2) &&
    !!me(g).cards['nz_green_tate_yari'].ward);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_green_himeta');
  const drew = me(g).hand.length === 1;
  kill(g, me(g).field[0]);
  cardCheck('nz_green_himeta', '登場時・死亡時に1枚引く', drew && me(g).hand.length === 2);
}
{
  const g = setup();
  playId(g, 'nz_green_kyo_zugai');
  const f = me(g).field[0];
  const t = put(g, 1, 'nz_red_ashigaru'); t.tapped = true;
  const t2 = put(g, 1, 'nz_red_ashigaru'); t2.tapped = true;
  const r1 = attackFollower(g, 0, f, t);
  const r2 = attackFollower(g, 0, f, t2);
  cardCheck('nz_green_kyo_zugai', '出たターンにモンスター攻撃可・初めてタップでアンタップし2回攻撃',
    !r1.error && !r2.error && foe(g).field.length === 0);
  const g2 = setup();
  playId(g2, 'nz_green_kyo_zugai');
  const r3 = attackLeader(g2, 0, me(g2).field[0]);
  cardCheck('nz_green_kyo_zugai', '出たターンはリーダー攻撃不可', !!r3.error);
}
{
  const g = setup();
  handCard(g, 0, 'nz_blue_shinkai'); handCard(g, 0, 'nz_blue_shinkai'); handCard(g, 0, 'nz_blue_shinkai');
  me(g).hand.unshift({ uid: uidSeq++, defId: 'nz_green_ata_nusumi' });
  play(g, 0, null);
  const f = me(g).field[0];
  cardCheck('nz_green_ata_nusumi', '登場時に手札1枚につき+0/+1', f.hp === 4 && f.maxHp === 4);
}
{
  const g = setup();
  me(g).maxEnergy = 10; me(g).energy = 10;
  const t1 = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_king');
  const t3 = put(g, 1, 'nz_white_pawn');
  handCard(g, 0, 'nz_blue_shinkai');
  me(g).hand.unshift({ uid: uidSeq++, defId: 'nz_green_kodai_daisho' });
  const discardUids = [me(g).hand[1].uid];
  play(g, 0, { side: 'foe', uid: t1.uid, discardUids });
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [t2.uid]);
  cardCheck('nz_green_kodai_daisho', 'マナ1破壊・手札1枚捨て・相手2体まで破壊',
    me(g).maxEnergy === 9 && me(g).hand.length === 0 &&
    !foe(g).field.includes(t1) && !foe(g).field.includes(t2) && foe(g).field.includes(t3));
}
{
  const g = setup();
  playId(g, 'nz_green_inishie');
  const placed = !!me(g).fieldCard;
  me(g).maxEnergy = 10; me(g).energy = 10;
  setDeck(g, 0, 5);
  playId(g, 'nz_green_kodai_kizu');
  cardCheck('nz_green_inishie', 'フィールド：マナが破壊された時1枚引く',
    placed && me(g).hand.length === 1);
}
{
  const g = setup();
  me(g).maxEnergy = 10; me(g).energy = 10;
  playId(g, 'nz_green_futomashiki');
  cardCheck('nz_green_futomashiki', '登場時にマナ4回復（コスト5支払い後5→9）', me(g).energy === 9);
}

// ===== 黒 =====
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  const f = put(g, 0, 'nz_black_otsukotsu');
  kill(g, f);
  cardCheck('nz_black_otsukotsu', '死亡時に敵1体ランダム体力-1', t.hp === 6 && t.maxHp === 6);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_white_queen');
  const own2 = put(g, 0, 'nz_white_king');
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_black_crowley', { side: 'foe', uid: t.uid });
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [own.uid]);
  cardCheck('nz_black_crowley', '登場時に自分の1体と相手の1体を選んで2ダメージ',
    pending && own.hp === 5 && own2.hp === 5 && t.hp === 5);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_black_staltula');
  kill(g, f);
  cardCheck('nz_black_staltula', '死亡時に1枚ドロー', me(g).hand.length === 1);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_pawn');
  const f = put(g, 0, 'nz_black_yosei');
  kill(g, f);
  const pending = g.pendingChoice && g.pendingChoice.kind === 'dmgChoiceFoe';
  if (pending) resolve(g, 0, 0, [t.uid]);
  cardCheck('nz_black_yosei', '死亡時に相手1体を選んで1ダメージ',
    pending && t.hp === 6 && t2.hp === 2);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_black_dekubaba');
  setDeck(g, 0, 10);
  attackLeader(g, 0, f);
  cardCheck('nz_black_dekubaba', '攻撃時に自分の山札2枚を墓地へ',
    me(g).deck.length === 8 && me(g).discard.length === 2);
}
{
  const g = setup();
  setDeck(g, 0, 10); setDeck(g, 1, 10);
  playId(g, 'nz_black_negai');
  cardCheck('nz_black_negai', '相手が1枚ドロー、自分3ドロー',
    foe(g).hand.length === 1 && me(g).hand.length === 3);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_black_likelike');
  const atk = put(g, 1, 'nz_white_king');
  g.turn = 1;
  attackLeader(g, 1, atk, f.uid);
  cardCheck('nz_black_likelike', '防御時に戦闘相手を永続攻撃-3・体力-1',
    atk.atk === 2 && atk.maxHp === 4);
  const g2 = setup();
  const t1 = put(g2, 1, 'nz_red_ashigaru');
  const t2 = put(g2, 1, 'nz_white_pawn');
  const f2 = put(g2, 0, 'nz_black_likelike');
  kill(g2, f2);
  cardCheck('nz_black_likelike', '死亡時に相手2体にランダム攻撃+2',
    t1.atk === 3 && t2.atk === 3);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_black_wolfos');
  const drew = me(g).hand.length === 2;
  kill(g, me(g).field[0]);
  cardCheck('nz_black_wolfos', '登場時2ドロー／死亡時山札4枚墓地へ',
    drew && me(g).deck.length === 4 && me(g).discard.length >= 4);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_white_queen', { hp: 10, maxHp: 10 });
  playId(g, 'nz_black_kibun');
  cardCheck('nz_black_kibun', '自分相手問わずランダム2ダメージ×3回', own.hp === 4);
}
{
  const g = setup();
  setDeck(g, 0, 10); setDeck(g, 1, 10);
  playId(g, 'nz_black_zant');
  const f = me(g).field[0];
  const ok1 = me(g).hand.length === 1 && foe(g).deck.length === 9;
  f.sick = false;
  attackLeader(g, 0, f);
  const ok2 = me(g).hand.length === 2 && foe(g).deck.length === 7;
  const atk = put(g, 1, 'nz_red_ashigaru');
  f.tapped = false; f.attacked = false;
  g.turn = 1;
  attackLeader(g, 1, atk, f.uid);
  cardCheck('nz_black_zant', '登場時・攻撃時・防御時にドロー＋相手山札を墓地へ',
    ok1 && ok2 && me(g).hand.length === 3 && foe(g).deck.length === 6);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_pawn');
  playId(g, 'nz_black_akuma_migite', { side: 'foe', uid: t.uid });
  cardCheck('nz_black_akuma_migite', '相手モンスター1体を破壊',
    !foe(g).field.includes(t) && foe(g).field.includes(t2));
}
{
  const g = setup();
  playId(g, 'nz_black_goma');
  const f = me(g).field.find(x => me(g).cards[x.defId].name === '甲殻寄生獣ゴーマ');
  const ok1 = fieldNames(g, 0).includes('幼生ゴーマ');
  f.sick = false;
  attackLeader(g, 0, f);
  const ok2 = fieldNames(g, 0).filter(n => n === '幼生ゴーマ').length === 2;
  kill(g, f);
  resolvePending(g);
  cardCheck('nz_black_goma', '登場時・攻撃時・死亡時に幼生ゴーマを出す',
    ok1 && ok2 && fieldNames(g, 0).filter(n => n === '幼生ゴーマ').length === 3);
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_black_goma');
  const atk = put(g2, 1, 'nz_red_ashigaru');
  g2.turn = 1;
  game.attack(g2, 1, atk.uid, { type: 'leader' });
  cardCheck('nz_black_goma', '相手の攻撃をブロックできない（選択待ちにならず通る）',
    !g2.pendingChoice && me(g2).hp === 19);
  void f2;
}
{
  const g = setup();
  const own = put(g, 0, 'nz_white_queen');
  const t = put(g, 1, 'nz_white_king');
  playId(g, 'nz_black_badmode');
  const ok = t.tapped === true && own.hp === 1 && t.hp === 1;
  const atk = put(g, 0, 'nz_red_ashigaru');
  attackLeader(g, 0, atk);
  cardCheck('nz_black_badmode', '相手全体タップ・全員体力1・このターン相手リーダー体力減らない',
    ok && foe(g).hp === 20);
}
{
  const g = setup();
  playId(g, 'nz_black_tenshi');
  const placed = !!me(g).fieldCard;
  setDeck(g, 0, 10); setDeck(g, 1, 10);
  game.endTurn(g, 0); // 相手ターン開始時に選択
  const pending = g.pendingChoice && g.pendingChoice.kind === 'tenshi' && g.pendingChoice.pi === 1;
  if (pending) resolve(g, 1, 0, null);
  const milled = foe(g).deck.length === 7; // ドロー1＋墓地2
  game.endTurn(g, 1); // 自分ターン開始時に選択
  const own = put(g, 0, 'nz_red_ashigaru');
  const t = put(g, 1, 'nz_white_pawn');
  const pending2 = g.pendingChoice && g.pendingChoice.kind === 'tenshi' && g.pendingChoice.pi === 0;
  if (pending2) resolve(g, 0, 1, null); // 自分のモンスター1体破壊
  const destroyed = !me(g).field.includes(own) && t.atk === 1;
  game.endTurn(g, 0);
  resolvePending(g);
  game.endTurn(g, 1); // 自分ターン開始時
  const pending3 = g.pendingChoice && g.pendingChoice.kind === 'tenshi';
  if (pending3) resolve(g, 0, 2, null); // 相手にランダム+2/+2を2回
  cardCheck('nz_black_tenshi', 'フィールド：各ターン開始時に3択（墓地／自壊／相手バフ）から1つ',
    placed && pending && milled && pending2 && destroyed && pending3 && t.atk === 5 && t.hp === 6);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_black_fuin');
  setDeck(g, 0, 11);
  const a0 = game.effAtk(g, 0, f);
  setDeck(g, 0, 10);
  const a1 = game.effAtk(g, 0, f);
  setDeck(g, 0, 5);
  const a2 = game.effAtk(g, 0, f);
  attackLeader(g, 0, f);
  const after1 = foe(g).hp;
  attackLeader(g, 0, f);
  cardCheck('nz_black_fuin', '山札10以下で攻撃+4、5以下でさらに+5・2回攻撃',
    a0 === 0 && a1 === 4 && a2 === 9 && after1 === 11 && foe(g).hp === 2);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_black_girahim');
  const t = put(g, 1, 'nz_white_king');
  const ward = put(g, 1, 'nz_white_pawn');
  game.attack(g, 0, f.uid, { type: 'leader' });
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [ward.uid]); // 守護を破壊してからブロック選択
  const blockPending = g.pendingChoice && g.pendingChoice.kind === 'block';
  if (blockPending) resolve(g, 1, -1, []); // 守護が消えたのでブロックしない
  cardCheck('nz_black_girahim', '攻撃時に相手1体を選んで破壊（ブロック選択より先、詰まらない）',
    pending && !foe(g).field.includes(ward) && foe(g).field.includes(t) && foe(g).hp === 15);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_red_ashigaru');
  const t1 = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_king');
  const t3 = put(g, 1, 'nz_white_pawn');
  playId(g, 'nz_black_shitto', { side: 'own', uid: own.uid });
  const pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [t1.uid, t2.uid]);
  cardCheck('nz_black_shitto', '自分の1体を破壊し相手2体を選んで破壊',
    pending && !me(g).field.includes(own) && !foe(g).field.includes(t1) &&
    !foe(g).field.includes(t2) && foe(g).field.includes(t3));
  const g2 = setup();
  const r = playId(g2, 'nz_black_shitto');
  cardCheck('nz_black_shitto', '自分のモンスターがいなければ使えない', !!r.error);
}
{
  const g = setup();
  setDeck(g, 1, 10);
  playId(g, 'nz_black_bongobongo');
  const f = me(g).field[0];
  const ok1 = foe(g).deck.length === 6;
  f.sick = false;
  attackLeader(g, 0, f);
  const ok2 = foe(g).deck.length === 2;
  attackLeader(g, 0, f);
  cardCheck('nz_black_bongobongo', '登場時・攻撃時に相手山札4枚墓地へ・2回攻撃',
    ok1 && ok2 && foe(g).hp === 16);
}
{
  const g = setup();
  const t1 = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_king');
  playId(g, 'nz_black_gold', { side: 'foe', uid: t1.uid });
  cardCheck('nz_black_gold', '相手1体を山札に戻し、その後相手全体破壊',
    foe(g).field.length === 0 && foe(g).deck.some(c => c.defId === 'nz_white_queen'));
  void t2;
}
{
  const g = setup();
  const own = put(g, 0, 'nz_white_pawn');
  const t = put(g, 1, 'nz_white_pawn');
  setDeck(g, 0, 12); setDeck(g, 1, 8);
  playId(g, 'nz_black_beautiful');
  cardCheck('nz_black_beautiful', '各プレイヤー体力とモンスター攻守が山札枚数になる',
    me(g).hp === 12 && foe(g).hp === 8 && own.atk === 12 && own.hp === 12 && t.atk === 8 && t.hp === 8);
}

// ===== 桃 =====
{
  const g = setup();
  playId(g, 'nz_pink_niji');
  const placed = !!me(g).fieldCard;
  const own = put(g, 0, 'nz_white_queen'); // コスト6
  playId(g, 'nz_pink_yuyake', { side: 'own', uid: own.uid });
  const bounced = me(g).hand.find(c => c.defId === 'nz_white_queen');
  cardCheck('nz_pink_niji', 'フィールド：手札に戻ったモンスターのコスト-1（0にはならない）',
    placed && !!bounced && game.effCost(me(g), bounced) === 5);
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru');
  const b = put(g, 0, 'nz_white_pawn');
  const keep = put(g, 0, 'nz_white_king');
  const t = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_red_ashigaru');
  playId(g, 'nz_pink_ubaiguma');
  let pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [a.uid, b.uid]);
  const pending2 = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending2) resolve(g, 0, 0, [t.uid]);
  cardCheck('nz_pink_ubaiguma', '登場時に自分の他の2体を選んで戻し、相手1体のコントロールを得る',
    pending && pending2 && me(g).field.includes(keep) && me(g).field.includes(t) &&
    foe(g).field.includes(t2) && handNames(g, 0).includes('足軽'));
}
{
  const g = setup();
  const blue = put(g, 0, 'nz_blue_nodharma');
  const keep = put(g, 0, 'nz_white_king');
  playId(g, 'nz_pink_vrabbit');
  const f = me(g).field.find(x => me(g).cards[x.defId].name === 'ヴァーチュアル・ラビット');
  let pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [blue.uid]);
  const unblockable = f && (f.unblockable === true);
  f.sick = false;
  attackLeader(g, 0, f);
  cardCheck('nz_pink_vrabbit', '登場時に自分の他の1体を選んで戻し攻撃時+1/+0獲得・青/黒ならブロックされない',
    pending && unblockable && me(g).field.includes(keep) && f.atk === 4 && foe(g).hp === 16);
  const g2 = setup();
  const red = put(g2, 0, 'nz_red_ashigaru');
  playId(g2, 'nz_pink_vrabbit');
  const f2 = me(g2).field.find(x => me(g2).cards[x.defId].name === 'ヴァーチュアル・ラビット');
  if (g2.pendingChoice) resolve(g2, 0, 0, [red.uid]);
  cardCheck('nz_pink_vrabbit', '赤を戻したらブロックされないは得ない', !f2.unblockable);
}
{
  const g = setup();
  playId(g, 'nz_pink_aoiguma');
  const token = me(g).field.find(f => me(g).cards[f.defId].name === 'アオイグマのトークン');
  const ok = !!token && token.atk === 1 && token.hp === 1;
  kill(g, token);
  cardCheck('nz_pink_aoiguma', '登場時に1/1場を離れた時1ドローのトークンを出す（破壊時）',
    ok && me(g).hand.length === 1);
  const g2 = setup();
  playId(g2, 'nz_pink_aoiguma');
  const token2 = me(g2).field.find(f => me(g2).cards[f.defId].name === 'アオイグマのトークン');
  playId(g2, 'nz_pink_yuyake', { side: 'own', uid: token2.uid });
  cardCheck('nz_pink_aoiguma', 'トークンが手札に戻っても1枚引く（場を離れた時）',
    me(g2).hand.length === 2);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_red_ashigaru'); // 体力1
  setDeck(g, 0, 5);
  playId(g, 'nz_pink_waraiguma', { side: 'foe', uid: t.uid });
  cardCheck('nz_pink_waraiguma', '登場時に相手1体に2ダメージ、破壊したら1ドロー',
    !foe(g).field.includes(t) && me(g).hand.length === 1);
  const g2 = setup();
  const t2 = put(g2, 1, 'nz_white_queen');
  playId(g2, 'nz_pink_waraiguma', { side: 'foe', uid: t2.uid });
  cardCheck('nz_pink_waraiguma', '破壊できなければドローしない', t2.hp === 5 && me(g2).hand.length === 0);
}
{
  const g = setup();
  playId(g, 'nz_pink_shinkairuka');
  const f = me(g).field[0];
  const allColor = me(g).cards[f.defId].attr === '全';
  handCard(g, 0, 'nz_blue_shinkai');
  kill(g, f);
  cardCheck('nz_pink_shinkairuka', '色はすべて／死亡時に手札1枚捨てる',
    allColor && me(g).hand.length === 0);
}
{
  const g = setup();
  put(g, 0, 'nz_red_ashigaru'); // 赤
  put(g, 0, 'nz_blue_nodharma'); // 青
  playId(g, 'nz_pink_shihai');
  const f = me(g).field[0];
  cardCheck('nz_pink_shihai', '登場時に自分のモンスターを全て戻し、2色で+1/+1とブロックされない',
    me(g).field.length === 1 && f.atk === 6 && f.hp === 6 && f.unblockable === true &&
    me(g).hand.length === 2);
  const g2 = setup();
  put(g2, 0, 'nz_red_ashigaru');
  put(g2, 0, 'nz_blue_nodharma');
  put(g2, 0, 'nz_yellow_hirutobi');
  put(g2, 0, 'nz_green_nagaki');
  playId(g2, 'nz_pink_shihai');
  const f2 = me(g2).field[0];
  const rush = f2.sick === false;
  attackLeader(g2, 0, f2);
  cardCheck('nz_pink_shihai', '4色でスピードアタッカー＋アタック時お互いのリーダーに2ダメージ',
    rush && foe(g2).hp === 20 - 6 - 2 && me(g2).hp === 18);
  const g3 = setup();
  const f3 = put(g3, 0, 'nz_pink_shihai');
  const r = playId(g3, 'nz_pink_yuyake', { side: 'own', uid: f3.uid });
  cardCheck('nz_pink_shihai', '手札に戻せない', !!r.error && me(g3).field.includes(f3));
}
{
  const g = setup();
  const red = put(g, 0, 'nz_red_ashigaru');
  const keep = put(g, 0, 'nz_white_king');
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_pink_fujinzaru');
  const f = me(g).field.find(x => me(g).cards[x.defId].name === 'フウジンザル');
  let pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [red.uid]);
  const pending2 = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending2) resolve(g, 0, 0, [t.uid]);
  cardCheck('nz_pink_fujinzaru', '自分の他の1体と相手1体を選ぶ／相手を1/1にし赤・緑ならバトル',
    pending && pending2 && me(g).field.includes(keep) && t.atk === 1 && !foe(g).field.includes(t) && f.hp === 1);
}
{
  const g = setup();
  playId(g, 'nz_pink_gebita');
  const ok1 = me(g).field.filter(f => me(g).cards[f.defId].name === 'ゲビタのトークン').length === 1;
  const f = me(g).field.find(x => me(g).cards[x.defId].name === 'ゲビタハイエナ');
  kill(g, f);
  cardCheck('nz_pink_gebita', '登場時・死亡時に2/2トークンを出す',
    ok1 && me(g).field.filter(x => me(g).cards[x.defId].name === 'ゲビタのトークン').length === 2);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_white_pawn');
  const t = put(g, 1, 'nz_white_queen');
  const t2 = put(g, 1, 'nz_white_king');
  const f = put(g, 0, 'nz_pink_tonzura');
  kill(g, f);
  let pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [own.uid]);
  const pending2 = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending2) resolve(g, 0, 0, [t.uid]);
  const pending3 = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending3) resolve(g, 0, 0, [t2.uid]);
  cardCheck('nz_pink_tonzura', '死亡時に味方1体戻し相手1体破壊／白・黄なら相手1体タップ',
    pending && pending2 && pending3 && !foe(g).field.includes(t) && t2.tapped === true);
}
{
  const g = setup();
  handCard(g, 0, 'nz_blue_shinkai'); handCard(g, 0, 'nz_blue_shinkai');
  me(g).hand.unshift({ uid: uidSeq++, defId: 'nz_pink_suberurui' });
  play(g, 0, null);
  cardCheck('nz_pink_suberurui', '登場時に手札を全て捨て、場をスベルルイジンで埋める',
    me(g).hand.length === 0 && me(g).field.length === 5 &&
    fieldNames(g, 0).every(n => n === 'スベルルイジン'));
}
{
  const g = setup();
  playId(g, 'nz_pink_iwokaru');
  const token = me(g).field.find(f => me(g).cards[f.defId].name === 'イヲカルのトークン');
  const ok = !!token && token.atk === 3 && token.hp === 3;
  token.sick = false;
  attackLeader(g, 0, token);
  cardCheck('nz_pink_iwokaru', '登場時に3/3攻撃時このターン+1/+1のトークンを出す',
    ok && token.atk === 4 && foe(g).hp === 16);
}
{
  const g = setup();
  handCard(g, 0, 'nz_blue_shinkai'); handCard(g, 0, 'nz_blue_shinkai');
  me(g).hand.unshift({ uid: uidSeq++, defId: 'nz_pink_nekorobu' });
  const uids = me(g).hand.slice(1).map(c => c.uid);
  setDeck(g, 0, 10);
  play(g, 0, { discardUids: uids });
  cardCheck('nz_pink_nekorobu', '登場時に手札2枚まで山札に戻し同じ枚数引く',
    me(g).hand.length === 2 && me(g).deck.length === 10);
}
{
  const g = setup();
  const green = put(g, 0, 'nz_green_nagaki');
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_pink_hoeldog');
  let pending = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending) resolve(g, 0, 0, [green.uid]);
  const pending2 = g.pendingChoice && g.pendingChoice.kind === 'targetFx';
  if (pending2) resolve(g, 0, 0, [t.uid]);
  cardCheck('nz_pink_hoeldog', '緑・青を戻したら相手1体を破壊（戻す代わり）',
    pending && pending2 && !foe(g).field.includes(t) && handNames(g, 0).includes('長き首魁'));
  const g2 = setup();
  const red = put(g2, 0, 'nz_red_ashigaru');
  const t2 = put(g2, 1, 'nz_white_queen');
  playId(g2, 'nz_pink_hoeldog');
  if (g2.pendingChoice) resolve(g2, 0, 0, [red.uid]);
  if (g2.pendingChoice) resolve(g2, 0, 0, [t2.uid]);
  cardCheck('nz_pink_hoeldog', 'それ以外は相手1体を手札に戻す',
    !foe(g2).field.includes(t2) && handNames(g2, 1).includes('白のクイーン'));
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  playId(g, 'nz_pink_dada', { side: 'foe', uid: t.uid });
  const token = me(g).field.find(f => me(g).cards[f.defId].name === '駄々のトークン');
  const ok = !foe(g).field.includes(t) && handNames(g, 1).includes('白のクイーン') && !!token;
  const atk = put(g, 1, 'nz_white_king');
  g.turn = 1;
  attackLeader(g, 1, atk, token.uid);
  cardCheck('nz_pink_dada', '相手1体を手札に戻し2/1トークン／ブロック対象を-1/-0',
    ok && atk.atk === 4);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_pink_nemuru');
  const pending = g.pendingChoice && g.pendingChoice.kind === 'discardFromHand';
  const drew = me(g).hand.length === 2;
  resolvePending(g);
  cardCheck('nz_pink_nemuru', '2枚引き手札から1枚選んで捨てる',
    pending && drew && me(g).hand.length === 1 && me(g).discard.length === 2);
}
{
  const g = setup();
  put(g, 0, 'nz_red_ashigaru'); put(g, 0, 'nz_white_pawn');
  put(g, 1, 'nz_white_queen');
  playId(g, 'nz_pink_ikaku');
  cardCheck('nz_pink_ikaku', '場のモンスターをすべて持ち主の手札に戻す',
    me(g).field.length === 0 && foe(g).field.length === 0 &&
    me(g).hand.length === 2 && foe(g).hand.length === 1);
}
{
  const g = setup();
  playId(g, 'nz_pink_kaisuiyoku');
  cardCheck('nz_pink_kaisuiyoku', 'シンカイルカを2体出す',
    fieldNames(g, 0).filter(n => n === 'シンカイルカ').length === 2);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_pink_uwamezukai', { side: 'own', uid: own.uid });
  cardCheck('nz_pink_uwamezukai', '自分のモンスターを戻したらシンカイルカを出す',
    !me(g).field.includes(own) && fieldNames(g, 0).includes('シンカイルカ'));
  const g2 = setup();
  const t = put(g2, 1, 'nz_white_queen');
  playId(g2, 'nz_pink_uwamezukai', { side: 'foe', uid: t.uid });
  cardCheck('nz_pink_uwamezukai', '相手を戻した場合はシンカイルカを出さない',
    !foe(g2).field.includes(t) && me(g2).field.length === 0);
}
{
  const g = setup();
  const own = put(g, 0, 'nz_white_queen');
  const rBad = playId(g, 'nz_pink_yuyake', { side: 'foe', uid: own.uid });
  me(g).hand = [{ uid: uidSeq++, defId: 'nz_pink_yuyake' }];
  play(g, 0, { side: 'own', uid: own.uid });
  cardCheck('nz_pink_yuyake', '自分のモンスター1体を手札に戻す（相手は不可）',
    !!rBad.error && !me(g).field.includes(own) && handNames(g, 0).includes('白のクイーン'));
}

// ===== 白 =====
{
  const g = setup();
  const w = put(g, 0, 'nz_white_pawn');
  const r = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_white_checkmate');
  const buffed = w.atk === 4 && w.hp === 1 && r.atk === 1;
  w.sick = false;
  attackLeader(g, 0, w);
  cardCheck('nz_white_checkmate', '白のモンスター+3/+0・体力1・交戦時相手リーダーに2ダメージ',
    buffed && foe(g).hp === 20 - 4 - 2);
  game.endTurn(g, 0);
  cardCheck('nz_white_checkmate', '+3/+0はこのターンだけ', w.atk === 1);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_white_pawn');
  const atk = put(g, 1, 'nz_red_ashigaru');
  g.turn = 1;
  game.attack(g, 1, atk.uid, { type: 'leader' });
  const mustBlock = g.pendingChoice && g.pendingChoice.mustBlock === true;
  resolve(g, 0, 0, [f.uid]);
  cardCheck('nz_white_pawn', '守護で必須ブロック／ブロック時このターン+1/+1',
    mustBlock && f.atk === 2 && f.maxHp === 3);
  game.endTurn(g, 1);
  cardCheck('nz_white_pawn', 'ブロック時+1/+1はそのターンだけ', f.atk === 1 && f.maxHp === 2);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_white_rook');
  const atk = put(g, 1, 'nz_red_ashigaru');
  g.turn = 1;
  attackLeader(g, 1, atk, f.uid);
  cardCheck('nz_white_rook', '守護／ブロック時に1枚引く',
    !!me(g).cards['nz_white_rook'].ward && me(g).hand.length === 1);
}
{
  const g = setup();
  playId(g, 'nz_white_knight');
  const f = me(g).field[0];
  const t = put(g, 1, 'nz_red_ashigaru'); t.tapped = true;
  const r = attackFollower(g, 0, f, t);
  cardCheck('nz_white_knight', '場に出たターンにモンスターを攻撃できる',
    !r.error && !foe(g).field.includes(t));
  const g2 = setup();
  playId(g2, 'nz_white_knight');
  const r2 = attackLeader(g2, 0, me(g2).field[0]);
  cardCheck('nz_white_knight', '出たターンはリーダー攻撃不可', !!r2.error);
}
{
  const g = setup();
  const w = put(g, 0, 'nz_white_pawn', { hp: 1, maxHp: 2 });
  const r = put(g, 0, 'nz_red_ashigaru', { hp: 1, maxHp: 2 });
  put(g, 0, 'nz_white_bishop');
  game.endTurn(g, 0);
  cardCheck('nz_white_bishop', '守護／ターン終了時に白のモンスターを1回復',
    !!me(g).cards['nz_white_bishop'].ward && w.hp === 2 && r.hp === 1);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_white_queen');
  const atk1 = put(g, 1, 'nz_red_ashigaru');
  const atk2 = put(g, 1, 'nz_red_ashigaru');
  g.turn = 1;
  attackLeader(g, 1, atk1, f.uid);
  const untapped = f.tapped === false;
  attackLeader(g, 1, atk2, f.uid);
  cardCheck('nz_white_queen', '守護／各ターン初めてブロックする時アンタップ（2回目はタップしたまま）',
    untapped && f.tapped === true);
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_white_king');
  const f = me(g).field.find(x => me(g).cards[x.defId].name === '白のキング');
  cardCheck('nz_white_king', '場に出たとき自分のモンスターを+0/+3',
    a.hp === 4 && a.maxHp === 4 && f.hp === 8 && f.maxHp === 8);
}
{
  const g = setup();
  const a = put(g, 0, 'nz_red_ashigaru');
  playId(g, 'nz_white_enpassant');
  const notYet = a.hp === 1;
  roundTrip(g);
  cardCheck('nz_white_enpassant', '次の自分のターン開始時にランダムな味方1体に+0/+2',
    notYet && a.hp === 3 && a.maxHp === 3);
}
{
  const g = setup();
  setDeck(g, 0, 10);
  playId(g, 'nz_white_castling');
  cardCheck('nz_white_castling', '白のポーン2体を出し2枚引く',
    fieldNames(g, 0).filter(n => n === '白のポーン').length === 2 && me(g).hand.length === 2);
}
{
  const g = setup();
  const w = put(g, 0, 'nz_white_king'); // 5/5
  const t = put(g, 1, 'nz_red_ashigaru'); // 1/1
  playId(g, 'nz_white_promotion', { side: 'foe', uid: t.uid });
  cardCheck('nz_white_promotion', '白と相手がバトルし、勝ったら+1/+2',
    !foe(g).field.includes(t) && w.atk === 6 && w.hp === 6);
  const g2 = setup();
  const w2 = put(g2, 0, 'nz_white_pawn'); // 1/2
  const t2 = put(g2, 1, 'nz_white_king'); // 5/5
  playId(g2, 'nz_white_promotion', { side: 'foe', uid: t2.uid });
  cardCheck('nz_white_promotion', '負けたら+1/+2しない', !me(g2).field.includes(w2) && t2.hp === 4);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_white_ten');
  kill(g, f);
  const ok1 = me(g).field.includes(f) && f.hp === 2;
  kill(g, f);
  const ok2 = me(g).field.includes(f) && f.hp === 2;
  kill(g, f);
  cardCheck('nz_white_ten', '破壊されるとき体力2で踏みとどまる（2回まで）',
    ok1 && ok2 && !me(g).field.includes(f));
  const g2 = setup();
  const f2 = put(g2, 0, 'nz_white_ten');
  const atk = put(g2, 1, 'nz_red_ashigaru');
  g2.turn = 1;
  attackLeader(g2, 1, atk, f2.uid); // ブロックしてタップ
  const tappedAfterBlock = f2.tapped === true;
  game.endTurn(g2, 1);
  cardCheck('nz_white_ten', '守護／ターン終了時にアンタップ',
    !!me(g2).cards['nz_white_ten'].ward && tappedAfterBlock && f2.tapped === false);
}
{
  const g = setup();
  const t = put(g, 1, 'nz_white_queen');
  foe(g).attackedThisTurn = false; foe(g).attackedLastTurn = true;
  playId(g, 'nz_white_banmen');
  cardCheck('nz_white_banmen', '相手が攻撃しなかったターン、相手ランダム1体に-1/-2',
    t.atk === 3 && t.hp === 5);
  const g2 = setup();
  const t2 = put(g2, 1, 'nz_white_queen');
  foe(g2).attackedThisTurn = true;
  playId(g2, 'nz_white_banmen');
  cardCheck('nz_white_banmen', '相手が攻撃したターンは効果なし', t2.atk === 4 && t2.hp === 7);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_white_bobby');
  const t1 = put(g, 1, 'nz_white_queen');
  const atk = put(g, 1, 'nz_red_ashigaru');
  g.turn = 1;
  attackLeader(g, 1, atk, f.uid);
  cardCheck('nz_white_bobby', '守護／ブロックしたとき相手全体に永続-1/-0',
    t1.atk === 3 && atk.atk === 0);
}
{
  const g = setup();
  const f = put(g, 0, 'nz_white_boris');
  const atk = put(g, 1, 'nz_green_haoh');
  g.turn = 1;
  attackLeader(g, 1, atk, f.uid);
  cardCheck('nz_white_boris', '守護／防御時にバトルしているモンスターを破壊',
    !foe(g).field.includes(atk) && me(g).field.includes(f));
}
{
  const g = setup();
  put(g, 0, 'nz_white_fischer');
  const a = put(g, 0, 'nz_red_ashigaru');
  game.endTurn(g, 0); // 相手ターン開始：オーラ発動
  const buffed = a.atk === 3 && a.hp === 2;
  game.endTurn(g, 1);
  cardCheck('nz_white_fischer', '相手のターン中自分のモンスターは+2/+1（自分のターンで戻る）',
    buffed && a.atk === 1 && a.hp === 1);
}
{
  const g = setup();
  playId(g, 'nz_white_shatranji');
  cardCheck('nz_white_shatranji', '登場時に白のポーンと白のルークを1体ずつ出す',
    fieldNames(g, 0).includes('白のポーン') && fieldNames(g, 0).includes('白のルーク'));
}
{
  const g = setup();
  me(g).hp = 15;
  playId(g, 'nz_white_sennichite');
  const healed = me(g).hp === 17;
  kill(g, me(g).field[0]);
  cardCheck('nz_white_sennichite', '登場時・死亡時にリーダー2回復', healed && me(g).hp === 19);
}
{
  const g = setup();
  handCard(g, 0, 'nz_white_pawn');
  handCard(g, 0, 'nz_white_queen');
  handCard(g, 0, 'nz_red_ashigaru');
  me(g).hand.unshift({ uid: uidSeq++, defId: 'nz_white_zanzon' });
  play(g, 0, null);
  cardCheck('nz_white_zanzon', '登場時に手札の最もコストが高い白のカードをコピー',
    handNames(g, 0).filter(n => n === '白のクイーン').length === 2);
}
{
  const g = setup();
  playId(g, 'nz_white_ori');
  game.endTurn(g, 0);
  const atk = put(g, 1, 'nz_white_king');
  attackLeader(g, 1, atk);
  resolvePending(g);
  cardCheck('nz_white_ori', '次の相手ターン、自分のリーダーはダメージを受けない', me(g).hp === 20);
}
{
  const g = setup();
  playId(g, 'nz_white_check');
  game.endTurn(g, 0);
  foe(g).energy = 20;
  foe(g).hand = [0, 1, 2].map(() => ({ uid: uidSeq++, defId: 'nz_blue_shinkai' }));
  const r1 = game.playCard(g, 1, 0, null);
  const r2 = game.playCard(g, 1, 0, null);
  const r3 = game.playCard(g, 1, 0, null);
  cardCheck('nz_white_check', '次の相手ターン、相手は3枚以上プレイできない',
    !r1.error && !r2.error && !!r3.error);
}

// ===== カバレッジと結果表 =====
{
  const missing = ids.filter(id => !(results[id] && results[id].length >= 3));
  check('全144枚に監査シナリオがある（sanitize・説明＋効果検証）', missing.length === 0,
    missing.map(id => nazo.CARDS[id].name).join(','));
  const lines = [];
  lines.push('# 謎メンツ144枚 全カード効果監査 結果表');
  lines.push('');
  lines.push('`npm run test:audit`（test/nazoments-audit-test.js）で自動生成。各カードを実際にプレイ／トリガー発動させ、');
  lines.push('効果結果がテキスト通りか検証した記録。編集画面での保存保持は test/client-test.js の一括取り込み保存テストで検証。');
  lines.push('');
  let totalOk = 0, totalNg = 0;
  for (const attr of nazo.ATTRS) {
    const group = ids.filter(id => nazo.CARDS[id].attr === attr || (attr === '桃' && nazo.CARDS[id].attr === '全'));
    lines.push(`## ${attr}（${group.length}枚）`);
    lines.push('');
    lines.push('| カード | 結果 | 検証内容 |');
    lines.push('|---|---|---|');
    for (const id of group) {
      const rs = results[id] || [];
      const ng = rs.filter(r => !r.ok);
      totalOk += rs.length - ng.length; totalNg += ng.length;
      lines.push(`| ${nazo.CARDS[id].name} | ${ng.length ? '❌ ' + ng.length + '件失敗' : '✅'} | ${rs.map(r => (r.ok ? '' : '❌') + r.label).join('／')} |`);
    }
    lines.push('');
  }
  lines.push(`合計: ${totalOk}件合格 / ${totalNg}件失敗（144枚）`);
  lines.push('');
  fs.writeFileSync(path.join(__dirname, 'nazoments-audit-results.md'), lines.join('\n'));
  console.log(`監査結果表: test/nazoments-audit-results.md（${totalOk}件合格 / ${totalNg}件失敗）`);
}

console.log(`\n結果: ${passes}件合格 / ${failures}件失敗`);
process.exit(failures ? 1 : 0);
