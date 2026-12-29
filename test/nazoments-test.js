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
  const n = ids.filter(id => nazo.CARDS[id].attr === a || (a === '桃' && nazo.CARDS[id].attr === '全')).length;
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
        ? Object.fromEntries(Object.keys(o).sort()
            .filter(k => o[k] !== false && o[k] !== null && k !== 'needsTarget')
            .map(k => [k, canon(o[k])])) : o;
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
  g.turnCount = 2; // 先攻1ターン目の攻撃禁止を回避して効果検証する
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
    me.hand = [{ uid: uidSeq++, defId: id }, { uid: uidSeq++, defId: 'nz_red_ashigaru' }]; // 捨てる手札の確保
    putFollower(g, 0, 'nz_white_pawn');
    putFollower(g, 1, 'nz_white_pawn');
    putFollower(g, 1, 'nz_red_ashigaru');
    const def = me.cards[id];
    let target = null;
    if (def.needsTarget === 'foe' || def.needsTarget === 'any' || def.needsTarget === 'foeOrLeader') target = { side: 'foe', uid: foe.field[0].uid };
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
  // バウンス（夕焼けは自分のモンスターのみ）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  const tf = putFollower(g, 1, 'nz_white_queen');
  const own = putFollower(g, 0, 'nz_white_pawn');
  me.hand = [{ uid: uidSeq++, defId: 'nz_pink_yuyake' }];
  const rBad = game.playCard(g, 0, 0, { side: 'foe', uid: tf.uid });
  check('夕焼け：相手モンスターは戻せない', !!rBad.error);
  const r = game.playCard(g, 0, 0, { side: 'own', uid: own.uid });
  check('夕焼け：自分のモンスターを手札に戻す', !r.error && !me.field.includes(own) &&
    me.hand.some(c => c.defId === 'nz_white_pawn'));
}
{
  // 攻撃時トリガー＋2回攻撃＋モンスター攻撃不可（独眼竜）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  const f = putFollower(g, 0, 'nz_red_dokugan');
  const tf = putFollower(g, 1, 'nz_red_ashigaru'); tf.tapped = true;
  const r1 = game.attack(g, 0, f.uid, { type: 'follower', uid: tf.uid });
  check('独眼竜：モンスターを攻撃できない', !!r1.error);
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
  game.attack(g, 0, atk.uid, { type: 'leader' });
  game.resolveChoice(g, 1, 0, [boris.uid]); // ボリスでブロック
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
  check('流言：対象選択待ちになる', g.pendingChoice && g.pendingChoice.kind === 'targetFx');
  game.resolveChoice(g, 0, 0, [tf.uid]);
  check('流言：選んだ相手モンスターがタップされる', tf.tapped === true);
  game.playCard(g, 0, 0, null);
  game.endTurn(g, 0);
  check('タップされたモンスターは自分のターン開始でアンタップする', tf.tapped === false && tf.attacked === false);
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
  const pawn = putFollower(g, 1, 'nz_white_pawn'); // 守護（アンタップ）
  const r = game.attack(g, 0, f.uid, { type: 'follower', uid: pawn.uid });
  check('服部半蔵：アンタップの守護を直接攻撃できる', !r.error && !foe.field.includes(pawn));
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

// --- 仕様変更（テキスト通りの効果） ---
{
  // 山札偶数/奇数（蒼のワルツ・山流し）
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.deck = me.deck.slice(0, 10); // 偶数
  const handBefore = me.hand.length;
  me.hand = [{ uid: uidSeq++, defId: 'nz_blue_waltz' }];
  game.playCard(g, 0, 0, null);
  check('蒼のワルツ：山札偶数なら2枚ドロー', me.hand.length === 2);
  me.deck = me.deck.slice(0, 7); // 奇数
  me.hand = [{ uid: uidSeq++, defId: 'nz_blue_waltz' }];
  game.playCard(g, 0, 0, null);
  check('蒼のワルツ：山札奇数なら3枚ドロー', me.hand.length === 3);
}
{
  // フィールドカード（虹）＋コスト軽減
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_pink_niji' }, { uid: uidSeq++, defId: 'nz_pink_yuyake' }];
  const own = putFollower(g, 0, 'nz_red_dokugan'); // コスト6
  game.playCard(g, 0, 0, null);
  check('虹の架け橋：フィールドに出る', !!me.fieldCard);
  game.playCard(g, 0, 0, { side: 'own', uid: own.uid });
  const bounced = me.hand.find(c => c.defId === 'nz_red_dokugan');
  check('虹：手札に戻ったモンスターのコスト-1', bounced && game.effCost(me, bounced) === 5);
  // フィールドは1枚まで（置き換え）
  me.hand.push({ uid: uidSeq++, defId: 'nz_green_inishie' });
  game.playCard(g, 0, me.hand.length - 1, null);
  check('フィールドは1枚まで（古の楽園に置き換わる）',
    me.cards[me.fieldCard.defId].name === '古の楽園' &&
    me.discard.some(c => c.defId === 'nz_pink_niji'));
  // 古の楽園：マナ破壊でドロー
  const handBefore = me.hand.length;
  me.maxEnergy = 10; me.energy = 20;
  me.hand.push({ uid: uidSeq++, defId: 'nz_green_kodai_kizu' });
  game.playCard(g, 0, me.hand.length - 1, null);
  check('古の楽園：マナ破壊で1枚ドロー', me.hand.length === handBefore + 1 && me.maxEnergy === 9);
}
{
  // コントロール奪取（ウバイグマ）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  putFollower(g, 0, 'nz_red_ashigaru'); putFollower(g, 0, 'nz_white_pawn');
  const tf = putFollower(g, 1, 'nz_white_queen');
  me.hand = [{ uid: uidSeq++, defId: 'nz_pink_ubaiguma' }];
  game.playCard(g, 0, 0, null);
  // 戻す自分の2体→奪う相手1体、の順に選ぶ
  game.resolveChoice(g, 0, 0, me.field.filter(f => me.cards[f.defId].name !== 'ウバイグマ').map(f => f.uid));
  game.resolveChoice(g, 0, 0, [tf.uid]);
  check('ウバイグマ：相手モンスターのコントロールを奪う',
    me.field.includes(tf) && !foe.field.includes(tf));
  check('ウバイグマ：自分の他の2体は手札に戻る', me.hand.length === 2);
}
{
  // 色参照（ヴァーチュアル・ラビット：青を戻すとブロックされない）
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  putFollower(g, 0, 'nz_blue_nodharma'); // 青
  me.hand = [{ uid: uidSeq++, defId: 'nz_pink_vrabbit' }];
  game.playCard(g, 0, 0, null);
  game.resolveChoice(g, 0, 0, [me.field.find(f => me.cards[f.defId].attr === '青').uid]);
  const rabbit = me.field.find(f => me.cards[f.defId].name === 'ヴァーチュアル・ラビット');
  check('ヴァーチュアル：青を戻すとブロックされない', !!rabbit && rabbit.unblockable === true);
}
{
  // シハイスルジンルイ：色数で段階効果
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  putFollower(g, 0, 'nz_red_ashigaru'); putFollower(g, 0, 'nz_blue_nodharma');
  me.hand = [{ uid: uidSeq++, defId: 'nz_pink_shihai' }];
  game.playCard(g, 0, 0, null);
  const f = me.field.find(x => me.cards[x.defId].name === 'シハイスルジンルイ');
  check('シハイスル：2色で+1/+1とブロックされない',
    !!f && f.atk === 6 && f.hp === 6 && f.unblockable === true && me.hand.length === 2);
}
{
  // 風林火山：2つ選ぶ
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  const tf = putFollower(g, 1, 'nz_white_queen');
  me.hand = [{ uid: uidSeq++, defId: 'nz_red_furinkazan' }];
  game.playCard(g, 0, 0, { choices: [1, 2] }); // 農民兵3体＋ランダム3ダメージx3
  check('風林火山：選んだ2つだけ発動（農民兵3体）',
    me.field.filter(f => me.cards[f.defId].name === '農民兵').length === 3);
  check('風林火山：相手モンスターに3ダメージx3', tf.hp <= 7 - 9 || !foe.field.includes(tf));
}
{
  // 火縄銃：リーダー3／モンスター5
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_red_hinawa' }, { uid: uidSeq++, defId: 'nz_red_hinawa' }];
  const hpBefore = foe.hp;
  game.playCard(g, 0, 0, { side: 'leader' });
  check('火縄銃：リーダー対象で3ダメージ', foe.hp === hpBefore - 3);
  const tf = putFollower(g, 1, 'nz_white_queen');
  game.playCard(g, 0, 0, { side: 'foe', uid: tf.uid });
  check('火縄銃：モンスター対象で5ダメージ', tf.hp === 2);
}
{
  // 海なる刺棘：マナ連動コスト軽減
  const g = setupGame(); const me = g.players[0];
  me.maxEnergy = 12; me.energy = 8;
  me.hand = [{ uid: uidSeq++, defId: 'nz_green_uminaru' }];
  const r = game.playCard(g, 0, 0, null);
  check('海なる刺棘：コスト20-マナ12=8で出せる', !r.error && me.energy === 0);
}
{
  // 大帝：マナ半分破壊＋同ダメージ
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20; me.maxEnergy = 10;
  me.hand = [{ uid: uidSeq++, defId: 'nz_green_taitei' }];
  game.playCard(g, 0, 0, null);
  check('大帝：マナ半分（5）破壊し相手リーダーに5ダメージ',
    me.maxEnergy === 5 && foe.hp === 15);
}
{
  // チェック：次の相手ターンは2枚まで
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_white_check' }];
  game.playCard(g, 0, 0, null);
  game.endTurn(g, 0);
  foe.energy = 20;
  foe.hand = [0, 1, 2].map(() => ({ uid: uidSeq++, defId: 'nz_red_shuriken' }));
  game.playCard(g, 1, 0, { side: 'leader' });
  game.playCard(g, 1, 0, { side: 'leader' });
  const r = game.playCard(g, 1, 0, { side: 'leader' });
  check('チェック：相手は3枚目をプレイできない', !!r.error);
}
{
  // 天使フィールド：ターン開始時に選択
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_black_tenshi' }];
  game.playCard(g, 0, 0, null);
  game.endTurn(g, 0);
  check('天使：相手ターン開始時に選択待ちになる',
    !!g.pendingChoice && g.pendingChoice.pi === 1);
  const deckBefore = g.players[1].deck.length;
  game.resolveChoice(g, 1, 0, null);
  check('天使：山札2枚を墓地へ選べる', g.players[1].deck.length === deckBefore - 2);
}
{
  // 水流のロック：3ドロー後に2枚山札へ戻す選択
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_blue_suiryu' }];
  game.playCard(g, 0, 0, null);
  check('水流：ドロー後に戻す選択待ち', me.hand.length === 3 &&
    !!g.pendingChoice && g.pendingChoice.kind === 'returnToDeck');
  game.resolveChoice(g, 0, 0, [me.hand[0].uid, me.hand[1].uid]);
  check('水流：2枚山札に戻る', me.hand.length === 1);
}
{
  // イチカワイン：捨てた枚数だけバフ
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  const own = putFollower(g, 0, 'nz_white_pawn');
  const d1 = { uid: uidSeq++, defId: 'nz_red_shuriken' };
  const d2 = { uid: uidSeq++, defId: 'nz_red_shuriken' };
  me.hand = [{ uid: uidSeq++, defId: 'nz_blue_ichikawine' }, d1, d2];
  game.playCard(g, 0, 0, { discardUids: [d1.uid, d2.uid] });
  const totalStats = me.field.reduce((a, f) => a + f.atk + f.hp, 0);
  check('イチカワイン：2枚捨ててランダム+1/+2を2回',
    me.hand.length === 0 && totalStats === (1 + 2) + (3 + 4) + 2 * 3);
}
{
  // マツドローン：偶数ならコスト4サーチ
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.deck = [{ uid: uidSeq++, defId: 'nz_yellow_odorou' }, { uid: uidSeq++, defId: 'nz_red_shuriken' }];
  me.hand = [{ uid: uidSeq++, defId: 'nz_blue_matsudrone' }];
  game.playCard(g, 0, 0, null);
  check('マツドローン：山札からコスト4を取ってくる',
    me.hand.some(c => c.defId === 'nz_yellow_odorou'));
}
{
  // 大航海：戻したカードと同じコストを場へ
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  const own = putFollower(g, 0, 'nz_blue_nodharma'); // コスト3
  me.deck = [{ uid: uidSeq++, defId: 'nz_red_yumitori' }]; // コスト3
  me.hand = [{ uid: uidSeq++, defId: 'nz_blue_daiko' }];
  game.playCard(g, 0, 0, { side: 'own', uid: own.uid });
  check('大航海：同じコストのモンスターが場に出る',
    me.field.some(f => me.cards[f.defId].name === '海道一の弓取') &&
    me.deck.some(c => c.defId === 'nz_blue_nodharma'));
}
{
  // 負け犬フィールド：体力1の相手モンスターを破壊
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_yellow_makenu' }];
  game.playCard(g, 0, 0, null);
  const tf = putFollower(g, 1, 'nz_white_queen');
  tf.hp = 1;
  game._internal.resolveDeaths(g);
  check('負け犬：体力1になった相手モンスターを破壊', !foe.field.includes(tf));
}
{
  // 封印されしもの：山札枚数で攻撃力変化
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  const f = putFollower(g, 0, 'nz_black_fuin');
  me.deck = me.deck.slice(0, 10);
  check('封印：山札10枚以下で攻撃+4', game.effAtk(g, 0, f) === 4);
  me.deck = me.deck.slice(0, 5);
  check('封印：山札5枚以下でさらに+5', game.effAtk(g, 0, f) === 9);
}
{
  // Beautiful World：両者の体力・攻守が山札枚数に
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  putFollower(g, 0, 'nz_white_pawn'); putFollower(g, 1, 'nz_white_pawn');
  me.deck = me.deck.slice(0, 12); foe.deck = foe.deck.slice(0, 8);
  me.hand = [{ uid: uidSeq++, defId: 'nz_black_beautiful' }];
  game.playCard(g, 0, 0, null);
  check('Beautiful World：体力と攻守が山札枚数になる',
    me.hp === 12 && foe.hp === 8 && me.field[0].atk === 12 && foe.field[0].hp === 8);
}
{
  // 嫉妬：自分のモンスターを破壊しないと使えない
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_black_shitto' }];
  const rBad = game.playCard(g, 0, 0, null);
  check('嫉妬：対象なしでは使えない', !!rBad.error);
  const own = putFollower(g, 0, 'nz_white_pawn');
  const sf1 = putFollower(g, 1, 'nz_white_pawn');
  const sf2 = putFollower(g, 1, 'nz_red_ashigaru');
  const sf3 = putFollower(g, 1, 'nz_white_queen');
  game.playCard(g, 0, 0, { side: 'own', uid: own.uid });
  check('嫉妬：自分1体破壊後、相手2体の破壊対象を選べる',
    !me.field.includes(own) && !!g.pendingChoice && g.pendingChoice.kind === 'targetFx');
  game.resolveChoice(g, 0, 0, [sf1.uid, sf3.uid]);
  check('嫉妬：選んだ相手2体を破壊（選ばなかった1体は残る）',
    !foe.field.includes(sf1) && !foe.field.includes(sf3) && foe.field.includes(sf2));
}
{
  // ファンファーレ対象選択（海道一の弓取・ワライグマ）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  const tf = putFollower(g, 1, 'nz_white_queen');
  const tf2 = putFollower(g, 1, 'nz_red_ashigaru');
  me.hand = [{ uid: uidSeq++, defId: 'nz_red_yumitori' }, { uid: uidSeq++, defId: 'nz_pink_waraiguma' }];
  game.playCard(g, 0, 0, { side: 'foe', uid: tf.uid });
  check('海道一の弓取：選んだ相手に2ダメージ', tf.hp === 5 && tf2.hp === 1);
  const handBefore = me.hand.length;
  game.playCard(g, 0, 0, { side: 'foe', uid: tf2.uid });
  check('ワライグマ：破壊したら1枚ドロー', !foe.field.includes(tf2) && me.hand.length === handBefore);
}

{
  // 歩く：2枚ドローと0/+1の両方が発動する（対象なしならドローのみ）
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_yellow_aruku' }];
  const handBefore = me.hand.length;
  const view = game.viewFor(g, 0).me.hand[0];
  check('歩く：選択式ではなく対象任意で届く', view.targetOptional === true && view.choose === null);
  const r = game.playCard(g, 0, 0, null);
  check('歩く：対象なしで2枚ドローだけ発動する', !r.error && me.hand.length === handBefore - 1 + 2,
    r.error || `手札${me.hand.length}`);
  const own = putFollower(g, 0, 'nz_white_pawn');
  const hpBefore = own.hp;
  me.hand = [{ uid: uidSeq++, defId: 'nz_yellow_aruku' }];
  const hb2 = me.hand.length;
  const r2 = game.playCard(g, 0, 0, { side: 'own', uid: own.uid });
  check('歩く：対象を選ぶとドローと0/+1の両方が発動する',
    !r2.error && own.hp === hpBefore + 1 && me.hand.length === hb2 - 1 + 2);
}
{
  // 斜陽：1枚ドローと体力1化の両方が発動する（対象なしならドローのみ）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_yellow_shayo' }];
  const handBefore = me.hand.length;
  const r = game.playCard(g, 0, 0, null);
  check('斜陽：対象なしで1枚ドローだけ発動する', !r.error && me.hand.length === handBefore,
    r.error || `手札${me.hand.length}`);
  const tf = putFollower(g, 1, 'nz_white_queen');
  me.hand = [{ uid: uidSeq++, defId: 'nz_yellow_shayo' }];
  const hb2 = me.hand.length;
  const r2 = game.playCard(g, 0, 0, { side: 'foe', uid: tf.uid });
  check('斜陽：対象を選ぶとドローと体力1化の両方が発動する',
    !r2.error && tf.hp === 1 && me.hand.length === hb2);
}
{
  // 色混合の開始マナ：単色3・2色2・3色1・無色は数えない・全色は1色
  const mk = (deckIds) => game.resolveLoadout({ cards: JSON.parse(JSON.stringify(nazo.CARDS)), deck: deckIds });
  const byAttr = (a, n) => Object.entries(nazo.CARDS).filter(([, c]) => c.attr === a)
    .slice(0, Math.ceil(n / 3)).flatMap(([id]) => [id, id, id]).slice(0, n);
  const one = mk(byAttr('赤', 30));
  check('色混合マナ：単色デッキは3スタート', game.startEnergyFor(one.cards, one.deckList) === 3);
  const two = mk([...byAttr('赤', 15), ...byAttr('青', 15)]);
  check('色混合マナ：2色デッキは2スタート', game.startEnergyFor(two.cards, two.deckList) === 2);
  const three = mk([...byAttr('赤', 10), ...byAttr('青', 10), ...byAttr('白', 10)]);
  check('色混合マナ：3色デッキは1スタート', game.startEnergyFor(three.cards, three.deckList) === 1);
  const four = mk([...byAttr('赤', 8), ...byAttr('青', 8), ...byAttr('白', 7), ...byAttr('緑', 7)]);
  check('色混合マナ：4色でも下限1', game.startEnergyFor(four.cards, four.deckList) === 1);
  const g = game.newGame('A', two);
  game.startGame(g, 'B', one, 0);
  check('色混合マナ：先攻2色は初ターン2コス・後攻単色は自分の初ターン3コス',
    g.players[0].maxEnergy === 2 && g.players[0].energy === 2);
  game.endTurn(g, 0);
  check('色混合マナ：後攻単色は3コススタート', g.players[1].maxEnergy === 3 && g.players[1].energy === 3);
  check('後攻補償：先攻4枚・後攻5枚', g.players[0].hand.length === 4 && g.players[1].hand.length === 6);
}
{
  // ブロック：任意ブロック／ブロックしない／タップ中はブロック不可／ブロックしたモンスターはタップ
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  const atk = putFollower(g, 0, 'nz_red_ashigaru'); // 1/1
  const blocker = putFollower(g, 1, 'nz_red_ashigaru');
  const hpBefore = foe.hp;
  game.attack(g, 0, atk.uid, { type: 'leader' });
  check('ブロック：リーダー攻撃で防御側の選択待ちになる',
    g.pendingChoice && g.pendingChoice.kind === 'block' && g.pendingChoice.pi === 1);
  const rAct = game.endTurn(g, 0);
  check('ブロック：選択待ち中は他の行動ができない', !!rAct.error);
  game.resolveChoice(g, 1, 0, [blocker.uid]);
  check('ブロック：ブロックするとリーダーは無傷で戦闘になる',
    foe.hp === hpBefore && !foe.field.includes(blocker) && !me.field.includes(atk));
  const atk2 = putFollower(g, 0, 'nz_red_ashigaru');
  const tappedBlocker = putFollower(g, 1, 'nz_red_ashigaru'); tappedBlocker.tapped = true;
  game.attack(g, 0, atk2.uid, { type: 'leader' });
  check('ブロック：タップ中しかいなければ選択なしでリーダーに通る',
    !g.pendingChoice && foe.hp === hpBefore - 1);
  const atk3 = putFollower(g, 0, 'nz_white_queen'); // 3/7
  const blocker2 = putFollower(g, 1, 'nz_white_queen');
  game.attack(g, 0, atk3.uid, { type: 'leader' });
  game.resolveChoice(g, 1, 0, [blocker2.uid]);
  check('ブロック：ブロックしたモンスターはタップする（白のクイーンは防御時アンタップ）',
    blocker2.tapped === false && blocker2.hp === 3);
}
{
  // 農民兵：アンタップ攻撃可。甲殻寄生獣ゴーマ：ブロック不可
  const g = setupGame(); const foe = g.players[1];
  const nomin = putFollower(g, 0, 'nz_red_nomin');
  const tf = putFollower(g, 1, 'nz_red_ashigaru');
  const r = game.attack(g, 0, nomin.uid, { type: 'follower', uid: tf.uid });
  check('農民兵：アンタップのモンスターを直接攻撃できる', !r.error && !foe.field.includes(tf));
  const g2 = setupGame();
  const atk = putFollower(g2, 0, 'nz_red_ashigaru');
  putFollower(g2, 1, 'nz_black_goma'); // ブロックできない
  const hpBefore = g2.players[1].hp;
  game.attack(g2, 0, atk.uid, { type: 'leader' });
  check('甲殻寄生獣ゴーマ：ブロックできないのでリーダーに通る',
    !g2.pendingChoice && g2.players[1].hp === hpBefore - 1);
}
{
  // 対象選択できるトリガー効果（剣なる山・盾なる槍・族長ギラヒム・共食いクロウリー）
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  const tsurugi = putFollower(g, 0, 'nz_green_tsurugi_yama');
  const tf1 = putFollower(g, 1, 'nz_white_queen');
  const tf2 = putFollower(g, 1, 'nz_red_ashigaru');
  game.attack(g, 0, tsurugi.uid, { type: 'leader' });
  game.resolveChoice(g, 0, 0, [tf1.uid]); // 攻撃時：選んだ相手を-2/-2
  check('剣なる山：攻撃時に選んだ相手モンスターを-2/-2できる', tf1.hp === 5 && tf2.hp === 1);
  game.resolveChoice(g, 1, 0, [tf1.uid]); // 守護のtf1でブロック（戦闘後も残る）
  const tate = putFollower(g, 0, 'nz_green_tate_yari');
  tate.hp = 0; game._internal.resolveDeaths(g);
  check('盾なる槍：死亡時に対象選択待ちになる', g.pendingChoice && g.pendingChoice.kind === 'targetFx');
  game.resolveChoice(g, 0, 0, [tf1.uid]);
  check('盾なる槍：選んだ相手モンスターを破壊できる', !foe.field.includes(tf1) && foe.field.includes(tf2));
  const gira = putFollower(g, 0, 'nz_black_girahim');
  game.attack(g, 0, gira.uid, { type: 'leader' });
  game.resolveChoice(g, 0, 0, [tf2.uid]);
  check('族長ギラヒム：攻撃時に選んだ相手モンスターを破壊できる', !foe.field.includes(tf2));
  game.resolveChoice(g, 1, 0, []);
  const own = putFollower(g, 0, 'nz_white_queen');
  const tf3 = putFollower(g, 1, 'nz_white_queen');
  me.hand = [{ uid: uidSeq++, defId: 'nz_black_crowley' }];
  game.playCard(g, 0, 0, { side: 'foe', uid: tf3.uid });
  check('共食いクロウリー：自分のモンスターへの2ダメージも対象を選べる',
    g.pendingChoice && g.pendingChoice.kind === 'targetFx' && tf3.hp === 5);
  game.resolveChoice(g, 0, 0, [own.uid]);
  check('共食いクロウリー：選んだ自分のモンスターに2ダメージ', own.hp === 5);
}
{
  // マナ上限20：ブースト・回復でも20を超えない
  const g = setupGame(); const me = g.players[0];
  me.energy = 20; me.maxEnergy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_green_kodai_tairyoku' }];
  game.playCard(g, 0, 0, null);
  check('マナ上限20：ブーストしても最大20・現在20を超えない',
    me.maxEnergy === 20 && me.energy <= 20);
}

{
  // 手裏剣：「相手に1ダメージ」はリーダー／相手モンスター1体を選べる
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_red_shuriken' },
             { uid: uidSeq++, defId: 'nz_red_shuriken' },
             { uid: uidSeq++, defId: 'nz_red_shuriken' }];
  const view = game.viewFor(g, 0).me.hand[0];
  check('手裏剣：対象選択はリーダー／相手モンスター', view.needsTarget === 'foeOrLeader');
  const rBad = game.playCard(g, 0, 0, null);
  check('手裏剣：対象なしでは使えない', !!rBad.error);
  const hpBefore = foe.hp;
  const r1 = game.playCard(g, 0, 0, { side: 'leader' }); // 相手モンスター不在でもリーダーを選べる
  check('手裏剣：相手モンスター不在でもリーダーに1ダメージ', !r1.error && foe.hp === hpBefore - 1);
  const tf = putFollower(g, 1, 'nz_white_queen');
  const tf2 = putFollower(g, 1, 'nz_red_ashigaru');
  const r2 = game.playCard(g, 0, 0, { side: 'foe', uid: tf.uid });
  check('手裏剣：選んだ相手モンスター1体に1ダメージ（他は無傷）',
    !r2.error && tf.hp === 6 && tf2.hp === 1 && foe.hp === hpBefore - 1);
  const own = putFollower(g, 0, 'nz_white_pawn');
  const r3 = game.playCard(g, 0, 0, { side: 'own', uid: own.uid });
  check('手裏剣：自分のモンスターは対象にできない', !!r3.error);
}
{
  // 幼生ゴーマ：死亡時はランダムではなく相手モンスター1体を選んで1ダメージ
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  const yosei = putFollower(g, 0, 'nz_black_yosei');
  const tf = putFollower(g, 1, 'nz_white_queen');
  const tf2 = putFollower(g, 1, 'nz_red_ashigaru');
  yosei.hp = 0;
  game._internal.resolveDeaths(g);
  check('幼生ゴーマ：死亡時に対象選択待ちになる（まだ誰も傷つかない）',
    !!g.pendingChoice && g.pendingChoice.kind === 'dmgChoiceFoe' && g.pendingChoice.pi === 0 &&
    tf.hp === 7 && tf2.hp === 1);
  const view = game.viewFor(g, 0);
  check('幼生ゴーマ：選択待ちが持ち主にだけ届く',
    !!view.pendingChoice && view.pendingChoice.amount === 1 && !game.viewFor(g, 1).pendingChoice);
  const rBad = game.resolveChoice(g, 0, 0, [999999999]);
  check('幼生ゴーマ：いない対象では解決できない', !!rBad.error && !!g.pendingChoice);
  const r = game.resolveChoice(g, 0, 0, [tf.uid]);
  check('幼生ゴーマ：選んだ相手モンスター1体に1ダメージ',
    !r.error && tf.hp === 6 && tf2.hp === 1 && !g.pendingChoice);
  // 相手モンスター不在なら不発で選択待ちにならない
  const g2 = setupGame();
  const y2 = putFollower(g2, 0, 'nz_black_yosei');
  y2.hp = 0;
  game._internal.resolveDeaths(g2);
  check('幼生ゴーマ：相手モンスター不在なら選択待ちにならない', !g2.pendingChoice);
}
{
  // 単体ダメージ対象必須スペルは対象不在で使えない（ノーマルC／ファイアボール相当）
  const g = setupGame(); const me = g.players[0];
  me.energy = 20;
  me.hand = [{ uid: uidSeq++, defId: 'nz_blue_normalc' }];
  const r = game.playCard(g, 0, 0, null);
  check('ノーマルC：場にモンスターがいなければ使えない', !!r.error);
}


{
  // 作成カード：ファンファーレ単体ダメージ／リーダーかモンスター選択が保持され発動する
  const ff = game.sanitizeCard({ type: 'follower', name: '狙撃手', cost: 3, atk: 2, hp: 2,
    fanfare: { dmgTarget: 2 } }, 'custom_sniper');
  check('作成カード：登場時に対象の相手モンスターへダメージを選べる形で保持される',
    !!ff && ff.needsTarget === 'foe' && ff.fanfare.dmgTarget === 2);
  const sp = game.sanitizeCard({ type: 'spell', name: '選択弾', cost: 2,
    fx: { dmgTargetOrLeader: [2, 3] } }, 'custom_choice_shot');
  check('作成カード：リーダーか相手モンスターを選ぶダメージが保持される',
    !!sp && sp.needsTarget === 'foeOrLeader' && JSON.stringify(sp.fx.dmgTargetOrLeader) === '[2,3]');
}


{
  // 思想犯：攻撃時に手札を捨てる選択肢は出ず、防御側が通常通りブロック選択できる
  const g = setupGame(); const me = g.players[0], foe = g.players[1];
  const atk = putFollower(g, 0, 'nz_yellow_shisohan');
  const blk = putFollower(g, 1, 'nz_white_pawn');
  const handBefore = me.hand.length;
  const r = game.attack(g, 0, atk.uid, { type: 'leader' });
  check('思想犯：攻撃でブロック選択待ちだけになる（捨てる選択肢なし）',
    !r.error && !!g.pendingChoice && g.pendingChoice.kind === 'block' &&
    g.pendingChoice.pi === 1 && g.pendingQueue.length === 0 && me.hand.length === handBefore,
    JSON.stringify(g.pendingChoice));
  const rb = game.resolveChoice(g, 1, 0, [blk.uid]);
  check('思想犯：防御側がブロックできて戦闘が解決する',
    !rb.error && !g.pendingChoice && foe.hp === 20 && atk.hp <= 0);
}


{
  // 破壊系カード全件点検：対象選択が出るか、選んだモンスターが実際に破壊されるか
  // 撲する鎧（登場時・相手1体破壊）／悪魔の右手（スペル・相手1体破壊）
  for (const [id, label] of [['nz_green_nagusuru', '撲する鎧'], ['nz_black_akuma_migite', '悪魔の右手']]) {
    const g = setupGame(); const me = g.players[0], foe = g.players[1];
    me.energy = 20; me.maxEnergy = 20;
    const tf1 = putFollower(g, 1, 'nz_white_pawn');
    const tf2 = putFollower(g, 1, 'nz_white_queen');
    me.hand = [{ uid: uidSeq++, defId: id }];
    check(`${label}：対象選択（相手）で届く`, game.viewFor(g, 0).me.hand[0].needsTarget === 'foe');
    const rBad = game.playCard(g, 0, 0, { side: 'own', uid: tf1.uid });
    check(`${label}：自分のモンスターは対象にできない`, !!rBad.error);
    const r = game.playCard(g, 0, 0, { side: 'foe', uid: tf2.uid });
    check(`${label}：選んだ相手モンスター1体を破壊（他は残る）`,
      !r.error && !foe.field.includes(tf2) && foe.field.includes(tf1), r.error || '');
  }
  // 対象不在：撲する鎧は対象なしでも出せる（破壊だけ不発）。悪魔の右手は使えない
  {
    const g = setupGame(); const me = g.players[0];
    me.energy = 20; me.maxEnergy = 20;
    me.hand = [{ uid: uidSeq++, defId: 'nz_green_nagusuru' }, { uid: uidSeq++, defId: 'nz_black_akuma_migite' }];
    const r1 = game.playCard(g, 0, 0, null);
    check('撲する鎧：相手不在でも出せる（マナだけ減る）',
      !r1.error && me.field.length === 1 && me.maxEnergy === 19);
    const r2 = game.playCard(g, 0, 0, null);
    check('悪魔の右手：相手不在では使えない', !!r2.error);
  }
  // 古代の代償：対象1体＋選択1体の計2体まで破壊
  {
    const g = setupGame(); const me = g.players[0], foe = g.players[1];
    me.energy = 20; me.maxEnergy = 20;
    const tf1 = putFollower(g, 1, 'nz_white_pawn');
    const tf2 = putFollower(g, 1, 'nz_white_queen');
    const tf3 = putFollower(g, 1, 'nz_white_king');
    me.hand = [{ uid: uidSeq++, defId: 'nz_green_kodai_daisho' }, { uid: uidSeq++, defId: 'nz_white_pawn' }];
    game.playCard(g, 0, 0, { side: 'foe', uid: tf2.uid, discardUids: [me.hand[1].uid] });
    check('古代の代償：1体目を破壊し2体目の対象選択待ちになる',
      !foe.field.includes(tf2) && !!g.pendingChoice && g.pendingChoice.kind === 'targetFx');
    game.resolveChoice(g, 0, 0, [tf3.uid]);
    check('古代の代償：選んだ2体目も破壊（残りは無傷）',
      !foe.field.includes(tf3) && foe.field.includes(tf1));
  }
  // 破王（全体）／Gold（1体戻して全体破壊）
  {
    const g = setupGame(); const me = g.players[0], foe = g.players[1];
    me.energy = 20;
    putFollower(g, 0, 'nz_white_pawn'); putFollower(g, 1, 'nz_white_queen');
    me.hand = [{ uid: uidSeq++, defId: 'nz_green_haoh' }];
    game.playCard(g, 0, 0, null);
    check('破王：このモンスター以外すべて破壊', me.field.length === 1 && foe.field.length === 0);
    const g2 = setupGame(); const me2 = g2.players[0], foe2 = g2.players[1];
    me2.energy = 20;
    const gf1 = putFollower(g2, 1, 'nz_white_pawn');
    putFollower(g2, 1, 'nz_white_queen');
    me2.hand = [{ uid: uidSeq++, defId: 'nz_black_gold' }];
    game.playCard(g2, 0, 0, { side: 'foe', uid: gf1.uid });
    check('Gold：選んだ1体は山札へ、残りは全体破壊',
      foe2.field.length === 0 && foe2.deck.some(c => c.defId === 'nz_white_pawn'));
  }
  // 爆弾魔：破壊する味方3体を選べる（選ばなければ不発、2体だけは不可）
  {
    const g = setupGame(); const me = g.players[0], foe = g.players[1];
    me.energy = 20;
    const o1 = putFollower(g, 0, 'nz_white_pawn');
    const o2 = putFollower(g, 0, 'nz_white_rook');
    const o3 = putFollower(g, 0, 'nz_white_knight');
    const o4 = putFollower(g, 0, 'nz_white_queen');
    const tf = putFollower(g, 1, 'nz_white_king');
    me.hand = [{ uid: uidSeq++, defId: 'nz_yellow_bakudanma' }];
    game.playCard(g, 0, 0, null);
    check('爆弾魔：破壊する味方の対象選択待ちになる',
      !!g.pendingChoice && g.pendingChoice.kind === 'targetFx' && g.pendingChoice.side === 'own');
    const rBad = game.resolveChoice(g, 0, 0, [o1.uid, o2.uid]);
    check('爆弾魔：2体だけでは解決できない', !!rBad.error && !!g.pendingChoice);
    game.resolveChoice(g, 0, 0, [o1.uid, o2.uid, o3.uid]);
    check('爆弾魔：選んだ味方3体を破壊し相手全体を破壊（選ばなかった味方は残る）',
      !me.field.includes(o1) && me.field.includes(o4) && !foe.field.includes(tf));
    const g2 = setupGame(); const me2 = g2.players[0], foe2 = g2.players[1];
    me2.energy = 20;
    putFollower(g2, 0, 'nz_white_pawn'); putFollower(g2, 0, 'nz_white_rook'); putFollower(g2, 0, 'nz_white_knight');
    const tf2 = putFollower(g2, 1, 'nz_white_king');
    me2.hand = [{ uid: uidSeq++, defId: 'nz_yellow_bakudanma' }];
    game.playCard(g2, 0, 0, null);
    game.resolveChoice(g2, 0, 0, []);
    check('爆弾魔：選ばなければ味方も相手も破壊されない',
      me2.field.length === 4 && foe2.field.includes(tf2));
  }
  // トンズラブタ：戻す味方→破壊する相手→（白/黄なら）タップする相手、全部選べる
  {
    const g = setupGame(); const me = g.players[0], foe = g.players[1];
    const ownW = putFollower(g, 0, 'nz_white_pawn'); // 白
    const ownR = putFollower(g, 0, 'nz_red_ashigaru');
    const ton = putFollower(g, 0, 'nz_pink_tonzura');
    const tf1 = putFollower(g, 1, 'nz_white_queen');
    const tf2 = putFollower(g, 1, 'nz_white_king');
    ton.hp = 0; game._internal.resolveDeaths(g);
    check('トンズラブタ：死亡時に戻す味方の対象選択待ちになる',
      !!g.pendingChoice && g.pendingChoice.kind === 'targetFx' && g.pendingChoice.side === 'own');
    game.resolveChoice(g, 0, 0, [ownW.uid]);
    check('トンズラブタ：選んだ味方を手札に戻し、破壊対象の選択待ちになる',
      !me.field.includes(ownW) && me.field.includes(ownR) &&
      !!g.pendingChoice && g.pendingChoice.side === 'foe');
    game.resolveChoice(g, 0, 0, [tf1.uid]);
    check('トンズラブタ：選んだ相手を破壊し、白を戻したのでタップ対象の選択待ちになる',
      !foe.field.includes(tf1) && !!g.pendingChoice && g.pendingChoice.side === 'foe');
    game.resolveChoice(g, 0, 0, [tf2.uid]);
    check('トンズラブタ：選んだ相手をタップする', tf2.tapped === true && !g.pendingChoice);
  }
  // ホエルドッグ：戻す味方と相手を選べる。緑/青を戻せば破壊、それ以外はバウンス
  {
    const g = setupGame(); const me = g.players[0], foe = g.players[1];
    me.energy = 20;
    const ownG = putFollower(g, 0, 'nz_green_nagaki'); // 緑
    const ownR = putFollower(g, 0, 'nz_red_ashigaru');
    const tf1 = putFollower(g, 1, 'nz_white_queen');
    const tf2 = putFollower(g, 1, 'nz_white_king');
    me.hand = [{ uid: uidSeq++, defId: 'nz_pink_hoeldog' }];
    game.playCard(g, 0, 0, null);
    check('ホエルドッグ：戻す味方の対象選択待ちになる',
      !!g.pendingChoice && g.pendingChoice.kind === 'targetFx' && g.pendingChoice.side === 'own');
    game.resolveChoice(g, 0, 0, [ownG.uid]);
    game.resolveChoice(g, 0, 0, [tf1.uid]);
    check('ホエルドッグ：緑を戻したら選んだ相手を破壊（他は残る）',
      !me.field.includes(ownG) && me.field.includes(ownR) &&
      !foe.field.includes(tf1) && foe.field.includes(tf2));
    const g2 = setupGame(); const me2 = g2.players[0], foe2 = g2.players[1];
    me2.energy = 20;
    const ownR2 = putFollower(g2, 0, 'nz_red_ashigaru'); // 赤
    const tf3 = putFollower(g2, 1, 'nz_white_queen');
    me2.hand = [{ uid: uidSeq++, defId: 'nz_pink_hoeldog' }];
    game.playCard(g2, 0, 0, null);
    game.resolveChoice(g2, 0, 0, [ownR2.uid]);
    game.resolveChoice(g2, 0, 0, [tf3.uid]);
    check('ホエルドッグ：赤を戻したら選んだ相手は手札に戻る（破壊されない）',
      !foe2.field.includes(tf3) && foe2.hand.some(c => c.defId === 'nz_white_queen'));
  }
  // 作成カード：登場時破壊・死亡時破壊選択・スペル破壊が保持される
  {
    const ff = game.sanitizeCard({ type: 'follower', name: '破壊者', cost: 4, atk: 2, hp: 2,
      fanfare: { destroyTarget: true } }, 'custom_destroyer');
    check('作成カード：登場時の相手1体破壊が保持され対象選択になる',
      !!ff && ff.needsTarget === 'foe' && ff.fanfare.destroyTarget === true);
    const lw = game.sanitizeCard({ type: 'follower', name: '道連れ', cost: 3, atk: 2, hp: 2,
      lastwords: { destroyChoiceFoe: 1 } }, 'custom_michizure');
    check('作成カード：死亡時の相手1体破壊選択が保持される',
      !!lw && lw.lastwords.destroyChoiceFoe === 1);
    const sp = game.sanitizeCard({ type: 'spell', name: '破壊弾', cost: 3,
      fx: { destroyTarget: true } }, 'custom_destroy_spell');
    check('作成カード：スペルの相手1体破壊が保持され対象選択になる',
      !!sp && sp.needsTarget === 'foe' && sp.fx.destroyTarget === true);
    // 再確認：プレイ時に対象を選べない場面の destroyTarget も黙って消えず、
    // 解決時に選べる destroyChoiceFoe に読み替えられて保持される
    const lwT = game.sanitizeCard({ type: 'follower', name: '道連れ2', cost: 3, atk: 2, hp: 2,
      lastwords: { destroyTarget: true } }, 'custom_michizure2');
    check('作成カード：死亡時の destroyTarget は相手1体破壊選択に読み替えて保持される',
      !!lwT && lwT.lastwords.destroyChoiceFoe === 1 && !lwT.lastwords.destroyTarget);
    const atkT = game.sanitizeCard({ type: 'follower', name: '暗殺者', cost: 3, atk: 2, hp: 2,
      onAttack: { destroyTarget: true } }, 'custom_assassin2');
    check('作成カード：攻撃時の destroyTarget は相手1体破壊選択に読み替えて保持される',
      !!atkT && atkT.onAttack.destroyChoiceFoe === 1);
    const grantT = game.sanitizeCard({ type: 'spell', name: '呪いの付与', cost: 2,
      fx: { grantLastwords: { destroyTarget: true } } }, 'custom_grant_destroy');
    check('作成カード：付与ラストワード内の破壊が保持される',
      !!grantT && grantT.fx.grantLastwords.destroyChoiceFoe === 1);
    const chooseT = game.sanitizeCard({ type: 'spell', name: '選択破壊', cost: 4,
      fx: { choose: { pick: 1, options: [{ destroyTarget: true }, { draw: 1 }] } } }, 'custom_choose_destroy');
    check('作成カード：選択肢の中の破壊が保持される',
      !!chooseT && chooseT.fx.choose.options[0].destroyChoiceFoe === 1);
  }
}

// --- 回復系：ニワカ雨ニモ負ケズの全体回復（ダメージの後に回復する） ---
{
  const runNiwaka = (odd) => {
    const g = setupGame(); const me = g.players[0];
    me.energy = 20; me.maxEnergy = 20;
    while ((me.deck.length % 2 === 1) !== odd) me.deck.pop();
    const a = putFollower(g, 0, 'nz_white_queen', { hp: 20, maxHp: 20 });
    const b = putFollower(g, 0, 'nz_white_king', { hp: 20, maxHp: 20 });
    me.hand = [{ uid: uidSeq++, defId: 'nz_blue_niwaka' }];
    const orig = Math.random;
    Math.random = () => 0; // ランダムダメージは全て先頭の自分のモンスターへ
    try { game.playCard(g, 0, 0, null); } finally { Math.random = orig; }
    return { a, b, g };
  };
  const oddR = runNiwaka(true);
  check('ニワカ雨ニモ負ケズ：山札奇数ならダメージ後に自分のモンスター全体を4回復（20→8→12、満タンは上限止まり）',
    oddR.a.hp === 12 && oddR.b.hp === 20, `a=${oddR.a.hp} b=${oddR.b.hp}`);
  const evenR = runNiwaka(false);
  check('ニワカ雨ニモ負ケズ：山札偶数なら回復しない（20→8）',
    evenR.a.hp === 8 && evenR.b.hp === 20, `a=${evenR.a.hp} b=${evenR.b.hp}`);
  // 作成カードの回復系がサニタイズで消えない（全体・単体・リーダー・付与・選択・条件内）
  const healSpell = game.sanitizeCard({ type: 'spell', name: '全体回復', cost: 3,
    fx: { healAllOwn: 4, healWhiteOwn: 2, healLeader: 3 } }, 'custom_heal_spell');
  check('作成カード：スペルの全体回復・白回復・リーダー回復が保持される',
    !!healSpell && healSpell.fx.healAllOwn === 4 && healSpell.fx.healWhiteOwn === 2 &&
    healSpell.fx.healLeader === 3);
  const healFollower = game.sanitizeCard({ type: 'follower', name: '回復者', cost: 3, atk: 2, hp: 5,
    fanfare: { healSelf: 2, healAllOwn: 1 }, lastwords: { healLeader: 2 } }, 'custom_healer');
  check('作成カード：登場時の自己回復・全体回復と死亡時のリーダー回復が保持される',
    !!healFollower && healFollower.fanfare.healSelf === 2 &&
    healFollower.fanfare.healAllOwn === 1 && healFollower.lastwords.healLeader === 2);
  const grantHeal = game.sanitizeCard({ type: 'spell', name: '回復付与', cost: 2,
    fx: { grantLastwords: { healAllOwn: 3 } } }, 'custom_grant_heal');
  check('作成カード：付与ラストワード内の全体回復が保持される',
    !!grantHeal && grantHeal.fx.grantLastwords.healAllOwn === 3);
  const chooseHeal = game.sanitizeCard({ type: 'spell', name: '選択回復', cost: 4,
    fx: { choose: { pick: 1, options: [{ healAllOwn: 4 }, { draw: 1 }] },
      ifDeckOdd: { healAllOwn: 4 } } }, 'custom_choose_heal');
  check('作成カード：選択肢・山札奇数条件の中の全体回復が保持される',
    !!chooseHeal && chooseHeal.fx.choose.options[0].healAllOwn === 4 &&
    chooseHeal.fx.ifDeckOdd.healAllOwn === 4);
}

console.log(`\n結果: ${passes}件合格 / ${failures}件失敗`);
process.exit(failures ? 1 : 0);
