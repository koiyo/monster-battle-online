// 謎メンツプリセットカードの検証テスト
// 実行: npm run test:nazo
const game = require('../game');
const nazo = require('../public/nazoments-cards');

let failures = 0, passes = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (cond) passes++; else failures++;
}
const ids = Object.keys(nazo.CARDS);

// --- 枚数（色別） ---
check('謎メンツカードは合計144枚', ids.length === 144, `${ids.length}枚`);
const expect = { '赤': 20, '青': 23, '黄': 21, '緑': 20, '黒': 20, '桃': 20, '白': 20 };
for (const a of nazo.ATTRS) {
  const n = ids.filter(id => nazo.CARDS[id].attr === a).length;
  check(`${a}は${expect[a]}枚`, n === expect[a], `${n}枚`);
}

// --- 全カードが sanitize を無変更で通る（コスト・スタッツ・効果が保持される） ---
{
  let bad = [];
  for (const id of ids) {
    const src = JSON.parse(JSON.stringify(nazo.CARDS[id]));
    const clean = game.sanitizeCard(JSON.parse(JSON.stringify(src)), id);
    if (!clean) { bad.push(id + ':null'); continue; }
    delete clean.needsTarget;
    const canon = (o) => Array.isArray(o) ? o.map(canon)
      : (o && typeof o === 'object')
        ? Object.fromEntries(Object.keys(o).sort().map(k => [k, canon(o[k])])) : o;
    if (JSON.stringify(canon(clean)) !== JSON.stringify(canon(src))) bad.push(id + ':changed');
  }
  check('全カードがsanitizeを無変更で通る', bad.length === 0, bad.join(','));
}

// --- 全カード入りセット＋謎メンツデッキが loadout として成立する ---
{
  const deck = [];
  for (const id of ids.slice(0, 10)) deck.push(id, id, id);
  const lo = game.resolveLoadout({ cards: JSON.parse(JSON.stringify(nazo.CARDS)), deck });
  check('謎メンツ全カード＋30枚デッキが採用される（フォールバックしない）',
    lo.fallback === false && lo.custom === true && lo.deckList.length === 30);
  check('取り込んだセットに144種＋トークンが入る',
    Object.keys(lo.cards).length === 145, `${Object.keys(lo.cards).length}種`);
}

// --- 全カードを実際にプレイできる（スモーク） ---
function setupGame() {
  const deck = [];
  for (const id of ids.slice(0, 10)) deck.push(id, id, id);
  const lo = game.resolveLoadout({ cards: JSON.parse(JSON.stringify(nazo.CARDS)), deck });
  const g = game.newGame('A', lo);
  game.startGame(g, 'B', lo, 0);
  return g;
}
let uidSeq = 900000;
function putFollower(g, pi, defId, opts = {}) {
  const p = g.players[pi];
  const def = p.cards[defId];
  const f = { uid: uidSeq++, defId, atk: def.atk, hp: def.hp, maxHp: def.hp,
    sick: false, attacked: false, granted: [], revivesUsed: 0, attacksUsed: 0,
    tapped: false, tempAtk: 0, tempHp: 0, ...opts };
  p.field.push(f);
  return f;
}
{
  const failed = [];
  for (const id of ids) {
    const g = setupGame();
    const me = g.players[0], foe = g.players[1];
    me.energy = 20; me.maxEnergy = 20;
    me.hand = [{ uid: uidSeq++, defId: id }];
    putFollower(g, 0, 'nz_white_pawn');
    putFollower(g, 1, 'nz_white_pawn');
    putFollower(g, 1, 'nz_red_ashigaru');
    const def = me.cards[id];
    let target = null;
    if (def.needsTarget === 'foe' || def.needsTarget === 'any') target = { side: 'foe', uid: foe.field[0].uid };
    else if (def.needsTarget === 'own') target = { side: 'own', uid: me.field[0].uid };
    try {
      const r = game.playCard(g, 0, 0, target);
      if (r.error) failed.push(`${id}(${def.name}): ${r.error}`);
    } catch (e) {
      failed.push(`${id}(${def.name}): 例外 ${e.message}`);
    }
  }
  check('全144枚が対戦でプレイできる', failed.length === 0, failed.join(' / '));
}

// --- 代表的な効果 ---
{
  // トークン召喚＋手札生成
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_red_taisho' }, { uid: uidSeq++, defId: 'nz_red_dairokuten' }];
  game.playCard(g, 0, 0, null);
  check('足軽大将：足軽トークンが出る', me.field.some(f => me.cards[f.defId].name === '足軽'));
  const handBefore = me.hand.length;
  game.playCard(g, 0, 0, null);
  check('第六天魔王：火縄銃3枚が手札に加わる',
    me.hand.length === handBefore - 1 + 3 &&
    me.hand.filter(c => me.cards[c.defId].name === '火縄銃').length === 3);
}
{
  // バウンス（対象any）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  const tf = putFollower(g, 1, 'nz_white_queen');
  me.hand = [{ uid: uidSeq++, defId: 'nz_pink_yuyake' }];
  const r = game.playCard(g, 0, 0, { side: 'foe', uid: tf.uid });
  check('夕焼け：相手フォロワーも手札に戻せる', !r.error && foe.field.length === 0 &&
    foe.hand.some(c => c.defId === 'nz_white_queen'));
}
{
  // 攻撃時トリガー＋2回攻撃＋フォロワー攻撃不可（独眼竜）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  const f = putFollower(g, 0, 'nz_red_dokugan');
  const tf = putFollower(g, 1, 'nz_white_pawn');
  const r1 = game.attack(g, 0, f.uid, { type: 'follower', uid: tf.uid });
  check('独眼竜：フォロワーを攻撃できない', !!r1.error);
  const hpBefore = foe.hp;
  game.attack(g, 0, f.uid, { type: 'leader' });
  check('独眼竜：攻撃時+2でリーダーに5ダメージ', foe.hp === hpBefore - 5, `foe.hp=${foe.hp}`);
  const r2 = game.attack(g, 0, f.uid, { type: 'leader' });
  check('独眼竜：2回攻撃できる（攻撃時+2が重なる）', !r2.error && foe.hp === hpBefore - 12);
  const r3 = game.attack(g, 0, f.uid, { type: 'leader' });
  check('独眼竜：3回目は攻撃できない', !!r3.error);
}
{
  // 防御時トリガー（ボリス：攻撃者を破壊）
  const g = setupGame(); const me = g.players[0];
  const atk = putFollower(g, 0, 'nz_red_ashigaru');
  const boris = putFollower(g, 1, 'nz_white_boris');
  game.attack(g, 0, atk.uid, { type: 'follower', uid: boris.uid });
  check('ボリス・スパスキー：防御時に攻撃者を破壊する', !me.field.includes(atk));
}
{
  // 踏みとどまり（天に届く白軍）
  const g = setupGame(); const me = g.players[0];
  const f = putFollower(g, 0, 'nz_white_ten');
  f.hp = 0;
  game._internal.resolveDeaths(g);
  check('天に届く白軍：体力2で踏みとどまる', me.field.includes(f) && f.hp === 2);
  f.hp = 0; game._internal.resolveDeaths(g);
  check('天に届く白軍：2回目も踏みとどまる', me.field.includes(f) && f.hp === 2);
  f.hp = 0; game._internal.resolveDeaths(g);
  check('天に届く白軍：3回目で破壊される', !me.field.includes(f));
}
{
  // タップ（流言）とリーダー防御（白の檻）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  const tf = putFollower(g, 1, 'nz_red_ashigaru');
  me.hand = [{ uid: uidSeq++, defId: 'nz_red_ryugen' }, { uid: uidSeq++, defId: 'nz_white_ori' }];
  game.playCard(g, 0, 0, null);
  check('流言：相手フォロワーがタップされる', tf.tapped === true);
  game.playCard(g, 0, 0, null);
  game.endTurn(g, 0);
  check('タップされたフォロワーは次のターン攻撃できない', tf.attacked === true);
  const atk = putFollower(g, 1, 'nz_red_ashigaru');
  const hpBefore = me.hp;
  game.attack(g, 1, atk.uid, { type: 'leader' });
  check('白の檻：リーダーはダメージを受けない', me.hp === hpBefore);
}
{
  // マナ操作・山札破壊・全体破壊（破王）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20; me.maxEnergy = 10;
  me.hand = [{ uid: uidSeq++, defId: 'nz_green_kodai_tairyoku' }];
  game.playCard(g, 0, 0, null);
  check('古代の大力：エネルギーの最大値が増える', me.maxEnergy === 11);
  const deckBefore = foe.deck.length;
  me.hand = [{ uid: uidSeq++, defId: 'nz_black_bongobongo' }];
  game.playCard(g, 0, 0, null);
  check('ボンゴボンゴ：相手の山札を4枚墓地へ', foe.deck.length === deckBefore - 4);
  putFollower(g, 0, 'nz_white_pawn'); putFollower(g, 1, 'nz_white_pawn');
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_green_haoh' }];
  game.playCard(g, 0, 0, null);
  check('破王：自分以外すべて破壊', me.field.length === 1 &&
    me.cards[me.field[0].defId].name === '破王' && foe.field.length === 0);
}
{
  // ターン終了時に手札に戻る（服部半蔵）＋守護無視
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  const f = putFollower(g, 0, 'nz_red_hanzo');
  putFollower(g, 1, 'nz_white_pawn'); // 守護
  const hpBefore = foe.hp;
  const r = game.attack(g, 0, f.uid, { type: 'leader' });
  check('服部半蔵：守護を無視してリーダーを攻撃できる', !r.error && foe.hp === hpBefore - 6);
  game.endTurn(g, 0);
  check('服部半蔵：ターン終了時に手札に戻る', !me.field.includes(f) &&
    me.hand.some(c => c.defId === 'nz_red_hanzo'));
}
{
  // このターン限りの強化が戻る（言争）
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  const f = putFollower(g, 0, 'nz_red_ashigaru');
  me.hand = [{ uid: uidSeq++, defId: 'nz_red_genso' }];
  game.playCard(g, 0, 0, { side: 'own', uid: f.uid });
  check('言争：このターン攻撃+4', f.atk === 5);
  game.endTurn(g, 0);
  check('言争：ターン終了で強化が戻る', f.atk === 1);
}

console.log(`\n結果: ${passes}件合格 / ${failures}件失敗`);
process.exit(failures ? 1 : 0);
