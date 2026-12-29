// 謎メンツ カードゲーム案（docs/nazoments-cards.md）のプリセットカード。
// 赤・青・黄・緑・黒・桃・白の7色。コスト・スタッツ・効果テキストはドキュメント通り。
// 効果は game.js の拡張効果システムでテキスト通りに実装している
// （解釈の詳細は README「謎メンツカード」参照）。
// ブラウザ（window.NAZOMENTS_CARDS）と Node（module.exports）の両方で読める。
(function () {
  const COLORS = {
    '赤': '#c0392b', '青': '#2478a6', '黄': '#c9a227', '緑': '#3d8b4f',
    '黒': '#3a3a44', '桃': '#d86a92', '白': '#b8b0a0',
  };
  // F(attr, name, icon, cost, atk, hp, text, extra) / S(attr, name, icon, cost, text, fx)
  function F(attr, name, icon, cost, atk, hp, text, extra) {
    return Object.assign({ type: 'follower', name, icon, color: COLORS[attr], attr, cost, atk, hp, text }, extra || {});
  }
  function S(attr, name, icon, cost, text, fx) {
    return { type: 'spell', name, icon, color: COLORS[attr], attr, cost, text, fx: fx || {} };
  }
  function FLD(attr, name, icon, cost, text, fieldKind) {
    return { type: 'field', name, icon, color: COLORS[attr], attr, cost, text, fx: {}, fieldKind };
  }
  // トークン／生成カードの定義（埋め込み用）
  const ashigaru = F('赤', '足軽', '🪖', 1, 1, 1, 'スピードアタッカー', { rush: true });
  const shuriken = S('赤', '手裏剣', '✴️', 1, '相手に1ダメージ（相手リーダーか相手モンスター1体を選ぶ）。', { dmgTargetOrLeader: [1, 1] });
  const ryugen = S('赤', '流言', '🗣️', 5, '相手のモンスターを2体タップする。さらにこのターン中、そのモンスターの攻撃-3。',
    { tapDebuffChoiceFoe: 2 });
  const hino = S('赤', '火縄銃', '🔫', 4, '相手に3ダメージ。モンスターを対象にした場合、+2ダメージ。', { dmgTargetOrLeader: [3, 5] });
  const nomin = F('赤', '農民兵', '🧑‍🌾', 2, 2, 1, '出たターンに相手のアンタップされていないモンスターもアタックできる。自分のターンの戦闘時攻撃+1',
    { rushVsFollower: true, attackUntapped: true, onAttack: { buffSelfTemp: [1, 0] } });
  const shinkai = S('青', '心海', '🌊', 1, '1枚ドロー。', { draw: 1 });
  function ultraCDef() {
    return F('青', 'ウルトラＣ', '🌟', 7, 5, 7, '登場時　山札が偶数なら、相手モンスター3体を山札に戻す。攻撃時　山札が偶数なら、自分のモンスターに+2/+2をランダム3回。',
      { fanfare: { ifDeckEven: { bounceChoiceFoeToDeck: 3 } },
        onAttack: { ifDeckEven: { buffRandomOwn: [2, 2, 3] } } });
  }
  function superCDef() {
    return F('青', 'スーパーＣ', '🦸', 4, 3, 4, '登場時　相手モンスター1体に4ダメージ。その後、山札が偶数なら「ウルトラＣ」を1枚山札に加える。攻撃時　1枚ドロー。',
      { fanfare: { dmgTarget: 4, ifDeckEven: { addToDeck: [{ def: ultraCDef(), count: 1 }] } },
        onAttack: { draw: 1 } });
  }
  const normalC = S('青', 'ノーマルC', '🅲', 1, '場のモンスター1体に1ダメージ。山札が奇数なら「スーパーC」を1枚山札に加える。',
    { dmgTarget: 1, targetAny: true, ifDeckOdd: { addToDeck: [{ def: superCDef(), count: 1 }] } });
  const superC = superCDef();
  const ultraC = ultraCDef();
  const hirutobi = F('黄', '昼鳶', '🦅', 1, 1, 1, '死亡時　ランダムな自分のモンスターを+1/+1する',
    { lastwords: { buffRandomOwn: [1, 1, 1] } });
  const yosei = F('黒', '幼生ゴーマ', '🪲', 3, 4, 1, '死亡時　このターン、相手のモンスター1体に1ダメージ',
    { lastwords: { dmgChoiceFoe: 1 } });
  const shinkairuka = Object.assign(
    F('桃', 'シンカイルカ', '🐬', 1, 1, 2, 'このモンスターの色はすべてである。死亡時　自分の手札を1枚選んで捨てる。',
      { lastwords: { discardChoice: { min: 1, max: 1 } } }),
    { attr: '全' });
  const pawn = F('白', '白のポーン', '♟️', 1, 1, 2, 'このモンスターがブロックする時、そのターン中+1/+1する',
    { ward: true, onBlock: { buffSelfTemp: [1, 1] } });
  const rook = F('白', '白のルーク', '🏰', 2, 2, 2, 'このモンスターがブロックする時、カードを1枚引く',
    { ward: true, onBlock: { draw: 1 } });
  // 生成されるコピーにも同じ効果を持たせる（入れ子はサニタイズ深さ制限まで）
  function replicantDef(depth) {
    depth = depth || 0;
    const inner = depth < 4 ? replicantDef(depth + 1)
      : F('黄', 'レプリカント', '🤖', 3, 2, 2, '攻撃時　レプリカントを出す');
    return F('黄', 'レプリカント', '🤖', 3, 2, 2, '攻撃時　レプリカントを出す',
      { onAttack: { summonDefs: [{ def: inner, count: 1 }] } });
  }
  function zoshokuDef(depth) {
    depth = depth || 0;
    const inner = depth < 4 ? zoshokuDef(depth + 1)
      : F('緑', '増殖する爪', '🦀', 2, 1, 1, '自分のターン終了時　増殖する爪を1体出す。');
    return F('緑', '増殖する爪', '🦀', 2, 1, 1, '自分のターン終了時　増殖する爪を1体出す。',
      { onTurnEnd: { summonDefs: [{ def: inner, count: 1 }] } });
  }
  function thousandDef(depth) {
    depth = depth || 0;
    const inner = depth < 1 ? thousandDef(depth + 1)
      : F('青', 'サウザンドリーブス', '🍃', 10, 6, 6, '登場時　山札が偶数なら、このモンスター+4/+4。攻撃時　山札が偶数なら、山札から「サウザンドリーブス」を場に出す。その後、山札に1枚加える。',
          { fanfare: { ifDeckEven: { buffSelf: [4, 4] } } });
    return F('青', 'サウザンドリーブス', '🍃', 10, 6, 6, '登場時　山札が偶数なら、このモンスター+4/+4。攻撃時　山札が偶数なら、山札から「サウザンドリーブス」を場に出す。その後、山札に1枚加える。',
      { fanfare: { ifDeckEven: { buffSelf: [4, 4] } },
        onAttack: { ifDeckEven: { search: { cost: 10, name: 'サウザンドリーブス', to: 'field', count: 1 },
          addToDeck: [{ def: inner, count: 1 }] } } });
  }
  function suberuDef(depth) {
    depth = depth || 0;
    const inner = depth < 3 ? suberuDef(depth + 1)
      : F('桃', 'スベルルイジン', '🦎', 10, 5, 5, '登場時　自分の手札を全て捨てる。自分の場をスベルルイジンで埋める。');
    return F('桃', 'スベルルイジン', '🦎', 10, 5, 5, '登場時　自分の手札を全て捨てる。自分の場をスベルルイジンで埋める。',
      { fanfare: { discardAllHand: true, summonDefs: [{ def: inner, count: 4 }] } });
  }

  const CARDS = {
    // ===== 赤（攻撃）20枚 =====
    nz_red_ashigaru: ashigaru,
    nz_red_shuriken: shuriken,
    nz_red_taisho: F('赤', '足軽大将', '🎌', 2, 2, 1, '足軽を1体出す。',
      { fanfare: { summonDefs: [{ def: ashigaru, count: 1 }] } }),
    nz_red_nomin: nomin,
    nz_red_yumitori: F('赤', '海道一の弓取', '🏹', 3, 2, 2, '登場時　相手のモンスター1体に2ダメージ。',
      { fanfare: { dmgTarget: 2 } }),
    nz_red_ranpa: F('赤', '忍者・乱破', '🥷', 3, 2, 3, '登場時　「手裏剣」を1枚手札に加える。',
      { fanfare: { addToHand: [{ def: shuriken, count: 1 }] } }),
    nz_red_genso: S('赤', '言争', '💬', 3, 'このターン自分のモンスター1体に攻撃+4', { buffTargetTemp: [4, 0] }),
    nz_red_suppa: F('赤', '忍者・素破', '🕵️', 4, 5, 2, '登場時　「流言」を1枚手札に加える。',
      { fanfare: { addToHand: [{ def: ryugen, count: 1 }] } }),
    nz_red_hinawa: hino,
    nz_red_choryo: F('赤', '今世の張良', '📜', 5, 3, 4, '自分のモンスターの攻撃時、一枚ドロー。',
      { onAllyAttack: { draw: 1 } }),
    nz_red_ryugen: ryugen,
    nz_red_dokugan: F('赤', '独眼竜', '🐲', 6, 3, 5, 'スピードアタッカー。戦闘時　このターン+2/+0。このモンスターが自分のターンに初めてタップしたときアンタップする。相手モンスターを攻撃できない。',
      { rush: true, onCombat: { buffSelfTemp: [2, 0] }, doubleAttack: true, cantAttackFollower: true }),
    nz_red_sekigahara: S('赤', '天下分け目の関ケ原', '⚔️', 6, '自分のモンスターに付与：戦闘時 永続的に+2/+0／戦闘勝利時 体力を1回復する。',
      { grantAbilitiesAllOwn: { onCombat: { buffSelf: [2, 0] }, onCombatWin: { healSelf: 1 } } }),
    nz_red_togoku: F('赤', '東国無双', '🗡️', 6, 5, 3, '戦闘ではこのモンスターの体力は0にならない。',
      { combatImmune: true }),
    nz_red_hinomoto: F('赤', '日ノ本一の兵', '🏯', 7, 4, 5, '登場時　相手のモンスターに2ダメージをランダムに3回。',
      { fanfare: { dmgRandomFoe: [2, 3] } }),
    nz_red_hanzo: F('赤', '忍者・服部半蔵', '🌙', 7, 6, 5, 'スピードアタッカー。アンタップしているモンスターをアタックできる。各ターン終了時に手札に戻る。',
      { rush: true, attackUntapped: true, returnEndTurn: true }),
    nz_red_furinkazan: S('赤', '風林火山', '🌪️', 7, '二つ選ぶ：味方全体にスピードアタッカー／農民兵3体／相手に3ダメージ×3回ランダム／味方全体+1/+2（攻撃不可）。',
      { choose: { pick: 2, options: [
        { rushAllOwn: true },
        { summonDefs: [{ def: nomin, count: 3 }] },
        { dmgRandomFoe: [3, 3] },
        { buffAllOwn: [1, 2], tapAllOwn: true },
      ] } }),
    nz_red_boshin: F('赤', '謀神', '🦉', 8, 2, 4, '登場時　3枚ドローする。死亡時　相手に2ダメージをランダムに3回与える。',
      { fanfare: { draw: 3 }, lastwords: { dmgRandomFoe: [2, 3] } }),
    nz_red_gunshin: F('赤', '軍神', '🛡️', 9, 7, 7, '戦闘勝利時　このモンスターの体力を2回復し、アンタップする。',
      { onCombatWin: { healSelf: 2, readySelf: true } }),
    nz_red_dairokuten: F('赤', '第六天魔王', '👹', 11, 9, 6, '登場時　「火縄銃」を3枚手札に加える。戦闘時　このターン+3/+0し、戦闘相手を-0/-3。戦闘勝利時　体力3回復。',
      { fanfare: { addToHand: [{ def: hino, count: 3 }] },
        onCombat: { buffSelfTemp: [3, 0], debuffCombatTarget: [0, -3] },
        onCombatWin: { healSelf: 3 } }),

    // ===== 青（山札）23枚 =====
    nz_blue_yachiyo: F('青', 'ヤチヨーヨー', '🪀', 1, 1, 2, '防御時　一枚ドロー',
      { ward: true, onBlock: { draw: 1 } }),
    nz_blue_shinkai: shinkai,
    nz_blue_narashino: F('青', 'ナラシノコギリ', '🪚', 2, 2, 2, '攻撃時　山札が偶数なら、このターンのみ攻撃+2。',
      { onAttack: { ifDeckEven: { buffSelfTemp: [2, 0] } } }),
    nz_blue_suiryu: S('青', '水流のロック', '🎸', 2, '3枚ドローする。その後、手札から2枚山札に戻す。',
      { drawThenChoice: { draw: 3, n: 2, returnToDeck: true } }),
    nz_blue_yamanagashi: F('青', '山流し', '⛰️', 3, 2, 3, '登場時　山札が偶数なら、攻撃+2、1枚ドロー。攻撃時　1枚ドロー。',
      { fanfare: { ifDeckEven: { buffSelf: [2, 0], draw: 1 } }, onAttack: { draw: 1 } }),
    nz_blue_nodharma: F('青', '野ダルマ', '🎎', 3, 3, 3, '登場時・攻撃時　「心海」を山札に1枚加える。',
      { fanfare: { addToDeck: [{ def: shinkai, count: 1 }] }, onAttack: { addToDeck: [{ def: shinkai, count: 1 }] } }),
    nz_blue_waltz: S('青', '蒼のワルツ', '💃', 3, '2枚ドローする。山札が奇数なら、さらに1枚ドローする。', { draw: 2, ifDeckOdd: { draw: 1 } }),
    nz_blue_ichihara: F('青', 'イチハライオン', '🦁', 4, 4, 3, '登場時　山札に「ノーマルC」を2枚追加する。',
      { fanfare: { addToDeck: [{ def: normalC, count: 2 }] } }),
    nz_blue_naritai: F('青', 'ナリタイコ', '🥁', 4, 2, 6, '攻撃時　手札を1枚捨てて、永続的に攻撃+1。',
      { onAttack: { discardChoice: { min: 1, max: 1 }, buffSelf: [1, 0] } }),
    nz_blue_toriyame: S('青', '真夏の通り雨', '🌦️', 4, '相手モンスター全体に2ダメージ。山札が奇数なら、さらに全体1ダメージ。',
      { dmgAllFoe: 2, ifDeckOdd: { dmgAllFoe: 1 } }),
    nz_blue_cassie: F('青', 'カッシーワ', '🦜', 5, 4, 4, '登場時　1枚ドロー。自分のターン開始時に攻撃4以下のモンスター1体を山札に戻してもよい。',
      { fanfare: { draw: 1 }, onTurnStart: { bounceFoeAtkAtMost: 4 } }),
    nz_blue_kaisei: S('青', '快晴', '☀️', 5, 'コスト4以下のモンスターを山札に戻す。山札が奇数なら、代わりにコスト7以下を戻す。',
      { bounceTargetMaxCost: { even: 4, odd: 7 } }),
    nz_blue_matsudrone: F('青', 'マツドローン', '🛸', 6, 4, 6, '登場時　山札が偶数ならコスト4のカードを山札から1枚取ってくる。攻撃時　山札が偶数ならコスト7のカードを取ってくる。',
      { fanfare: { ifDeckEven: { search: { cost: 4, to: 'hand', count: 1 } } },
        onAttack: { ifDeckEven: { search: { cost: 7, to: 'hand', count: 1 } } } }),
    nz_blue_ichikawine: F('青', 'イチカワイン', '🍷', 6, 3, 4, '登場時　手札を好きな枚数捨てても良い。捨てた枚数だけ自分のモンスターにランダム+1/+2を繰り返す。',
      { fanfare: { discardChoice: { min: 0, max: 9, perDiscardFx: { buffRandomOwn: [1, 2, 1] } } } }),
    nz_blue_niwaka: S('青', 'ニワカ雨ニモ負ケズ', '☔', 6, '場のすべてのモンスターにランダム3ダメージを4回。山札が奇数なら、自分のモンスターすべてに4回復。',
      { dmgRandomAll: [3, 4], ifDeckOdd: { healAllOwn: 4 } }),
    nz_blue_nashi: F('青', '梨の妖精', '🍐', 7, 6, 6, '登場時　山札が奇数なら、このモンスターは破壊される。死亡時　場のすべてのモンスターに4ダメージ。偶数なら相手だけにダメージ。',
      { fanfare: { ifDeckOdd: { destroySelf: true } },
        lastwords: { ifDeckEven: { dmgAllFoe: 4 }, ifDeckOdd: { dmgAllFoe: 4, dmgAllOwn: 4 } } }),
    nz_blue_daiko: S('青', '大航海', '⛵', 7, '自分のモンスターを1体選び、山札に戻す。その後、戻したカードと同じコストのモンスターを場に出す。',
      { bounceOwnSearchSameCost: true }),
    nz_blue_seishun: FLD('青', '青春狂騒曲', '🎷', 9, '自分のターン開始時に自分の手札の枚数以下の攻撃力を持つ相手モンスターを山札に戻す。', 'seishun'),
    nz_blue_umiyurei: S('青', '海の幽霊', '👻', 8, 'カードを5枚ドロー。山札が奇数なら、手札の枚数以下のコストの相手モンスターを1体山札に戻してもよい。',
      { draw: 5, bounceTargetMaxCostByHand: true, bounceOnlyIfDeckOdd: true }),
    nz_blue_thousand: thousandDef(0),
    nz_blue_normalc: normalC,
    nz_blue_superc: superC,
    nz_blue_ultrac: ultraC,

    // ===== 黄（横並び・バフ/デバフ）21枚 =====
    nz_yellow_hirutobi: hirutobi,
    nz_yellow_shisohan: F('黄', '思想犯', '📚', 2, 1, 2, '登場時　相手のモンスター一体を0/-1にする',
      { fanfare: { debuffTarget: [0, -1] } }),
    nz_yellow_nautilus: F('黄', 'ノーチラス', '🐚', 2, 1, 2, '登場時　昼鳶を出す',
      { fanfare: { summonDefs: [{ def: hirutobi, count: 1 }] } }),
    nz_yellow_tsuki: S('黄', '月に吠える', '🌕', 2, '味方モンスター一体を+2/0する', { buffTarget: [2, 0] }),
    nz_yellow_replicant: replicantDef(0),
    nz_yellow_cattleya: F('黄', 'カトレア', '🌸', 3, 2, 3, '登場時　自分のモンスターが三体以上なら相手一体を-2/0にする',
      { fanfare: { ifOwnCountAtLeast: { n: 3, fx: { debuffTarget: [-2, 0] } } } }),
    nz_yellow_aruku: S('黄', '歩く', '🚶', 3, '二枚ドローし、自分のモンスター一体に0/+1する（両方発動。対象がいなければドローのみ）', { draw: 2, buffTarget: [0, 1], bothEffects: true }),
    nz_yellow_odorou: S('黄', '踊ろうぜ', '🕺', 4, '自分のモンスターを全て+1/+1する', { buffAllOwn: [1, 1] }),
    nz_yellow_haruhisagi: F('黄', '春ひさぎ', '🌱', 4, 1, 3, '登場時　2/2死亡時一枚ドローのトークンを出す',
      { fanfare: { summonDefs: [{ def: F('黄', '春のトークン', '🌿', 2, 2, 2, '死亡時　一枚ドロー', { lastwords: { draw: 1 } }), count: 1 }] } }),
    nz_yellow_kazehami: S('黄', '風を食む', '🍃', 4, '相手一体を0/-3にする', { debuffTarget: [0, -3] }),
    nz_yellow_matasaburo: F('黄', '又三郎', '🌬️', 5, 2, 2, '登場時　他の自分のモンスターを全てすぐ攻撃できるようにする',
      { fanfare: { readyOtherOwn: true } }),
    nz_yellow_shayo: S('黄', '斜陽', '🌇', 5, '1枚ドローし、相手一体の体力を1にする（両方発動。対象がいなければドローのみ）', { draw: 1, setHpTarget: 1, bothEffects: true }),
    nz_yellow_bakudanma: F('黄', '爆弾魔', '💣', 6, 3, 3, '登場時　味方のモンスターを三体破壊したら、全ての相手モンスターを破壊する',
      { fanfare: { destroyOwnCountThenDestroyAllFoe: 3 } }),
    nz_yellow_amy: F('黄', 'エイミー', '🎤', 6, 3, 3, '登場時　他の自分の全てのモンスターに+2/+2する',
      { fanfare: { buffOtherOwn: [2, 2] } }),
    nz_yellow_elma: F('黄', 'エルマ', '🐉', 6, 4, 5, '登場時　自分のモンスターが三体以上なら相手か相手のモンスター一体に3ダメージ与える',
      { fanfare: { ifOwnCountAtLeast: { n: 3, fx: { dmgTargetOrLeader: [3, 3] } } } }),
    nz_yellow_makenu: FLD('黄', '負け犬にアンコールはいらない', '🎭', 7, '相手のモンスターが体力1になったら破壊する', 'makenu'),
    nz_yellow_tomin: S('黄', '冬眠', '🐻', 7, '自分のモンスター一体をタップし、+4/+4する', { tapBuffTarget: [4, 4] }),
    nz_yellow_juntomei: F('黄', '準透明人間', '🫥', 7, 5, 5, 'ブロックされない／出てすぐ攻撃できる',
      { unblockable: true, rush: true }),
    nz_yellow_bremen: F('黄', 'ブレーメン', '🎺', 8, 5, 6, '登場時　1/2トークンを自分のフィールド全てに出す',
      { fanfare: { summonDefs: [{ def: F('黄', 'ブレーメンの仲間', '🐴', 1, 1, 2, ''), count: 4 }] } }),
    nz_yellow_goto: S('黄', '強盗と花束', '💐', 8, '3/4死亡時ランダムな相手の体力を1にするモンスターと、3/4死亡時ランダムな自分のモンスターに+3/+4するモンスターを出す',
      { summonDefs: [
        { def: F('黄', '強盗', '🦹', 3, 3, 4, '死亡時　ランダムの相手のモンスター一体を体力1にする', { lastwords: { setHpRandomFoe: 1 } }), count: 1 },
        { def: F('黄', '花束', '🌹', 3, 3, 4, '死亡時　ランダムの自分のモンスターに+3/+4する', { lastwords: { buffRandomOwn: [3, 4, 1] } }), count: 1 },
      ] }),
    nz_yellow_dainidan: FLD('黄', '第二弾から出す', '✨', 4, '自分の場にモンスターが出たら自分のモンスターに+1/+1する（コスト未記載のため4で補完）', 'dainidan'),

    // ===== 緑（マナ）20枚 =====
    nz_green_kodai_tairyoku: S('緑', '古代の大力', '🌳', 3, '使用済みのマナを1つ得る', { gainMaxEnergy: 1 }),
    nz_green_kashikoi: F('緑', '賢き毒牙', '🐍', 5, 1, 2, '登場時　使用済みのマナを1つ得る。カードを1枚引く。',
      { fanfare: { gainMaxEnergy: 1, draw: 1 } }),
    nz_green_haoh: F('緑', '破王', '👑', 12, 9, 9, '登場時　このモンスター以外のモンスターを全て破壊する。',
      { fanfare: { destroyAllOther: true } }),
    nz_green_kodai_hoko: S('緑', '古代の咆哮', '🦖', 5, 'カードを3枚引く。', { draw: 3 }),
    nz_green_uminaru: F('緑', '海なる刺棘', '🌊', 20, 8, 8, 'このカードのコストはマナ1つにつき1減る。', { costReduceByMaxEnergy: true }),
    nz_green_kodai_ikari: S('緑', '古代の怒り', '🌋', 7, '相手すべてに3ダメージを与える。', { dmgAllFoe: 3, dmgLeader: 3 }),
    nz_green_nagusuru: F('緑', '撲する鎧', '🛡️', 4, 2, 2, '登場時　自分のマナを1つ破壊し、相手のモンスターを1体破壊する。',
      { fanfare: { loseMaxEnergy: 1, destroyTarget: true } }),
    nz_green_taitei: F('緑', '大帝', '🏛️', 12, 8, 8, '登場時　自分のマナを半分破壊し、失ったマナの数と同じダメージを相手リーダーに与える。',
      { fanfare: { halfManaDmgLeader: true } }),
    nz_green_kodai_kizu: S('緑', '古代の爪痕', '🐾', 1, '自分のマナを1つ破壊し、相手のモンスターにランダムで3ダメージを2回与える。',
      { loseMaxEnergy: 1, dmgRandomFoe: [3, 2] }),
    nz_green_kodai_kyusoku: S('緑', '古代の休息', '🛌', 9, '使用済みのマナを2つ得る。自分のリーダーを3回復する。',
      { gainMaxEnergy: 2, healLeader: 3 }),
    nz_green_nagaki: F('緑', '長き首魁', '🦕', 8, 7, 8, '（バニラ）', {}),
    nz_green_zoshoku: zoshokuDef(0),
    nz_green_tsurugi_yama: F('緑', '剣なる山', '⛰️', 7, 4, 6, '攻撃時/防御時　相手のモンスター1体を-2/-2する。',
      { onAttack: { debuffChoiceFoe: [-2, -2] }, onBlock: { debuffChoiceFoe: [-2, -2] } }),
    nz_green_tate_yari: F('緑', '盾なる槍', '🛡️', 10, 7, 7, '死亡時　相手のモンスター1体を破壊する。',
      { ward: true, lastwords: { destroyChoiceFoe: 1 } }),
    nz_green_himeta: F('緑', '秘めたる翼', '🪽', 3, 2, 1, '登場時/死亡時　カードを1枚引く。',
      { fanfare: { draw: 1 }, lastwords: { draw: 1 } }),
    nz_green_kyo_zugai: F('緑', '巨なる頭蓋', '💀', 7, 3, 5, '自分のターンに初めてタップした時アンタップする。出たターンにモンスターに攻撃できる。',
      { doubleAttack: true, rushVsFollower: true }),
    nz_green_ata_nusumi: F('緑', '夥しき盗み', '🦝', 4, 3, 1, '登場時　自分の手札の枚数1枚につき+0/+1を得る。',
      { fanfare: { buffSelfByHand: [0, 1] } }),
    nz_green_kodai_daisho: S('緑', '古代の代償', '⚖️', 4, '自分のマナを1つ破壊し、手札を1枚選んで捨て、相手のモンスター2体までを破壊する。',
      { loseMaxEnergy: 1, discardChoice: { min: 1, max: 1 }, destroyTarget: true, destroyChoiceFoe: 1 }),
    nz_green_inishie: FLD('緑', '古の楽園', '🌴', 6, 'マナが破壊された時、自分はデッキから1枚引く。', 'paradise'),
    nz_green_futomashiki: F('緑', '太ましき母', '🐘', 5, 2, 3, '登場時　マナを4回復する。',
      { fanfare: { gainEnergy: 4 } }),

    // ===== 黒（破壊）20枚 =====
    nz_black_otsukotsu: F('黒', '乙骨', '⚔️', 1, 2, 1, '死亡時　敵のモンスター1体にランダム体力-1',
      { lastwords: { buffRandomFoe: [0, -1, 1] } }),
    nz_black_crowley: F('黒', '共食いクロウリー', '🐦‍⬛', 2, 3, 2, '登場時　自分のモンスター1体に2ダメージ、相手のモンスター1体に2ダメージ',
      { fanfare: { dmgTarget: 2, dmgChoiceOwn: 2 } }),
    nz_black_staltula: F('黒', '骸骨蜘蛛スタルチュラ', '🕷️', 2, 1, 3, '死亡時　一枚ドロー',
      { lastwords: { draw: 1 } }),
    nz_black_yosei: yosei,
    nz_black_dekubaba: F('黒', '食人花デクババ', '🌺', 3, 3, 3, '攻撃時　自分の山札を2枚墓地へ',
      { onAttack: { millSelf: 2 } }),
    nz_black_negai: S('黒', '誰かの願いが叶うころ', '🌠', 3, '相手が1枚ドロー、自分3ドロー', { drawFoe: 1, draw: 3 }),
    nz_black_likelike: F('黒', 'ライクライク', '🪱', 4, 0, 6, '防御時　戦闘相手を永続的に攻撃-3、体力-1。死亡時　相手のモンスター2体にランダム攻撃+2',
      { ward: true, onBlock: { debuffAttacker: [-3, -1] }, lastwords: { buffRandomFoe: [2, 0, 2, 1] } }),
    nz_black_wolfos: F('黒', '戦士狼ウルフォス', '🐺', 4, 3, 4, '登場時　2枚ドロー。死亡時　自分の山札4枚墓地へ',
      { fanfare: { draw: 2 }, lastwords: { millSelf: 4 } }),
    nz_black_kibun: S('黒', 'きぶんじゃないの', '🎲', 4, '自分相手問わずにモンスターにランダムに2ダメージを3回',
      { dmgRandomAll: [2, 3] }),
    nz_black_zant: F('黒', '影の王ザント', '👤', 5, 4, 4, '登場時　1枚ドロー、相手の山札を1枚墓地へ。攻撃時　1枚ドロー、相手の山札を2枚墓地へ。防御時　1枚ドロー、相手の山札を1枚墓地へ',
      { fanfare: { draw: 1, millFoe: 1 }, onAttack: { draw: 1, millFoe: 2 },
        ward: true, onBlock: { draw: 1, millFoe: 1 } }),
    nz_black_akuma_migite: S('黒', '悪魔の右手', '😈', 5, '相手モンスターを1体破壊', { destroyTarget: true }),
    nz_black_goma: F('黒', '甲殻寄生獣ゴーマ', '🦂', 6, 6, 4, '登場時・攻撃時・死亡時　「幼生ゴーマ」を1体場に出す。相手の攻撃をブロックできない。',
      { cantBlock: true,
        fanfare: { summonDefs: [{ def: yosei, count: 1 }] },
        onAttack: { summonDefs: [{ def: yosei, count: 1 }] },
        lastwords: { summonDefs: [{ def: yosei, count: 1 }] } }),
    nz_black_badmode: S('黒', 'BADモード', '🌀', 6, '相手モンスターを全員タップする。このターン、場にあるすべてのモンスターの体力を1にする。相手プレイヤーの体力は減らない。',
      { tapAllFoe: true, setHpAll: 1, shieldFoeLeader: true }),
    nz_black_tenshi: FLD('黒', '僕たちは天使だった', '👼', 6, '各プレイヤーは自分のターンの初めに選択：山札2枚墓地へ／自分のモンスター1体破壊／相手にランダム2/2バフ2回', 'tenshi'),
    nz_black_fuin: F('黒', '封印されしもの', '⛓️', 7, 0, 10, '自分の山札が10枚以下なら攻撃+4、5枚以下ならさらに+5。自分のターンに初めてタップしたときアンタップする。',
      { atkByDeck: [[5, 9], [10, 4]], doubleAttack: true }),
    nz_black_girahim: F('黒', '族長ギラヒム', '🎩', 7, 5, 5, '攻撃時　相手のモンスターを1体破壊',
      { onAttack: { destroyChoiceFoe: 1 } }),
    nz_black_shitto: S('黒', '嫉妬されるべき人生', '🖤', 6, 'この呪文は自分のモンスターを1体破壊しないと使えない。相手のモンスターを2体破壊',
      { sacrificeOwnDestroyFoe: 2 }),
    nz_black_bongobongo: F('黒', '暗黒幻影花ボンゴボンゴ', '🌸', 8, 2, 6, '登場時・攻撃時　相手の山札を4枚墓地へ。自分のターンに初めてタップした際にアンタップする',
      { fanfare: { millFoe: 4 }, onAttack: { millFoe: 4 }, doubleAttack: true }),
    nz_black_gold: S('黒', 'Gold~また逢う日まで~', '🌇', 9, '相手のモンスターを1体選び山札に戻す。その後、相手モンスターを全体破壊',
      { bounceTargetToDeck: true, destroyAllFoe: true }),
    nz_black_beautiful: S('黒', 'Beautiful　World', '🌍', 10, '各プレイヤーの体力はそれぞれの山札の枚数と等しくなる。場にある各モンスターの攻撃と体力も山札の枚数と等しくなる',
      { beautifulWorld: true }),

    // ===== 桃（バウンス）20枚 =====
    nz_pink_niji: FLD('桃', '虹の架け橋', '🌈', 5, '自分の手札に戻ったモンスターのコストは1減る。0にはならない。', 'rainbow'),
    nz_pink_ubaiguma: F('桃', 'ウバイグマ', '🐻', 7, 1, 2, '登場時　自分の他のモンスター2体を手札に戻し、相手のモンスター1体のコントロールを得る。',
      { fanfare: { bounceOwnSteal: { bounce: 2 } } }),
    nz_pink_vrabbit: F('桃', 'ヴァーチュアル・ラビット', '🐰', 3, 3, 1, '登場時　自分の他のモンスター1体を手札に戻し、「攻撃時：永続的に+1/+0」を得る。青または黒なら「ブロックされない」も得る。',
      { fanfare: { gainUnblockableIfBounceColor: { colors: ['青', '黒'] } } }),
    nz_pink_aoiguma: F('桃', 'アオイグマ', '🧸', 2, 1, 2, '登場時　青/黒の1コスト1/1「場を離れた時:カードを1枚引く」トークンを1体出す',
      { fanfare: { summonDefs: [{ def: F('青', 'アオイグマのトークン', '🐾', 1, 1, 1, '場を離れた時:カードを1枚引く', { lastwords: { draw: 1 }, drawOnLeave: true }), count: 1 }] } }),
    nz_pink_waraiguma: F('桃', 'ワライグマ', '😆', 3, 2, 1, '登場時　相手のモンスター1体に2ダメージを与える。これで破壊した場合、デッキから1枚引く。',
      { fanfare: { dmgTarget: 2, drawIfTargetDestroyed: true } }),
    nz_pink_shinkairuka: shinkairuka,
    nz_pink_shihai: F('桃', 'シハイスルジンルイ', '🧑', 8, 5, 5, '手札に戻せない。登場時　自分のモンスターをすべて手札に戻す。戻した色1つにつき効果を得る（+1/+1、ブロックされない、リーダーに2ダメージ、スピードアタッカー）。',
      { cantBounce: true, fanfare: { bounceAllOwnColorTiers: true } }),
    nz_pink_fujinzaru: F('桃', 'フウジンザル', '🐒', 5, 2, 2, '登場時　自分の他のモンスター1体を手札に戻し、相手のモンスター1体を1/1にする。赤か緑ならそのモンスターとバトルする。',
      { fanfare: { bounceOwnBattleIfColor: { colors: ['赤', '緑'] } } }),
    nz_pink_gebita: F('桃', 'ゲビタハイエナ', '🦴', 5, 2, 2, '登場時・死亡時　2/2/2の黄/緑のトークンを出す。',
      { fanfare: { summonDefs: [{ def: F('黄', 'ゲビタのトークン', '🐕', 2, 2, 2, ''), count: 1 }] },
        lastwords: { summonDefs: [{ def: F('黄', 'ゲビタのトークン', '🐕', 2, 2, 2, ''), count: 1 }] } }),
    nz_pink_tonzura: F('桃', 'トンズラブタ', '🐷', 4, 3, 4, '死亡時　自分のモンスターを1体手札に戻し、相手のモンスター1体を破壊する。白か黄なら相手1体をタップする。',
      { lastwords: { tonzura: true } }),
    nz_pink_suberurui: suberuDef(0),
    nz_pink_iwokaru: F('桃', 'イヲカルキツネ', '🦊', 4, 1, 1, '登場時　3/3/2で赤/黄、「攻撃時、このターン中+1/+1する」トークンを1体出す',
      { fanfare: { summonDefs: [{ def: F('赤', 'イヲカルのトークン', '🦊', 2, 3, 3, '攻撃時、このモンスターをこのターン中+1/+1する',
          { onAttack: { buffSelfTemp: [1, 1] } }), count: 1 }] } }),
    nz_pink_nekorobu: F('桃', 'ネコロブネコ', '🐱', 2, 2, 2, '登場時　手札を2枚までデッキに戻し、同じ枚数のカードを引く。',
      { fanfare: { discardChoice: { min: 0, max: 2, returnToDeck: true, drawSame: true } } }),
    nz_pink_hoeldog: F('桃', 'ホエルドッグ', '🐶', 6, 5, 5, '登場時　自分のモンスターを1体手札に戻し、相手のモンスター1体を手札に戻す。緑・青を戻した場合は代わりに破壊する。',
      { fanfare: { bounceOwnFoeOrDestroy: { colors: ['緑', '青'] } } }),
    nz_pink_dada: S('桃', '駄々', '😤', 4, '相手のモンスターを1体手札に戻し、自分の場に白/赤の2コスト2/1トークンを出す。そのトークンは「ブロック対象を-1/-0する」を持つ',
      { bounceTarget: true,
        summonDefs: [{ def: F('白', '駄々のトークン', '🙄', 2, 2, 1, 'ブロック対象を-1/-0する',
          { ward: true, onBlock: { debuffAttacker: [-1, 0] } }), count: 1 }] }),
    nz_pink_nemuru: S('桃', 'ねむる', '😴', 2, '2枚引き、手札から1枚選んで捨てる。', { drawThenChoice: { draw: 2, n: 1, returnToDeck: false } }),
    nz_pink_ikaku: S('桃', '威嚇', '😱', 6, '場のモンスターをすべて持ち主の手札に戻す。', { bounceAll: true }),
    nz_pink_kaisuiyoku: S('桃', '海水浴', '🏖️', 3, 'シンカイルカを2体出す。',
      { summonDefs: [{ def: shinkairuka, count: 2 }] }),
    nz_pink_uwamezukai: S('桃', '上目遣い', '🥺', 3, 'モンスターを1体手札に戻す。自分のモンスターを戻した場合、シンカイルカを1体出す。',
      { bounceTarget: true, summonIfBouncedOwn: { def: shinkairuka, count: 1 } }),
    nz_pink_yuyake: S('桃', '夕焼け', '🌆', 1, '自分のモンスターを1体手札に戻す。', { bounceOwnTarget: true }),

    // ===== 白（防御）20枚 =====
    nz_white_checkmate: S('白', 'チェックメイト', '♔', 8, '自身の白のモンスターは+3/+0され、体力は1になり、交戦時相手のリーダーに2ダメージを持つ',
      { checkmate: true }),
    nz_white_pawn: pawn,
    nz_white_rook: rook,
    nz_white_knight: F('白', '白のナイト', '♞', 4, 4, 4, 'このモンスターは場に出たターン、モンスターをアタックできる',
      { rushVsFollower: true }),
    nz_white_bishop: F('白', '白のビショップ', '♝', 3, 1, 5, 'ターン終了時自身の場の白のモンスターを1回復する',
      { ward: true, onTurnEnd: { healWhiteOwn: 1 } }),
    nz_white_queen: F('白', '白のクイーン', '♛', 6, 4, 7, '各ターン初めてブロックする時アンタップする。',
      { ward: true, onBlock: { readySelfOncePerTurn: true } }),
    nz_white_king: F('白', '白のキング', '♚', 5, 5, 5, 'このモンスターが場に出たとき、自身の場のモンスターを+0/+3する',
      { fanfare: { buffAllOwn: [0, 3] } }),
    nz_white_enpassant: S('白', 'アンパッサン', '♟️', 2, '次の自分のターンの初めに自身のランダムなモンスター1体に+0/+2',
      { delayedFx: { buffRandomOwn: [0, 2, 1] } }),
    nz_white_castling: S('白', 'キャスリング', '🏰', 4, '自身の場に白のポーンを2体出す。カードを2枚引く。',
      { summonDefs: [{ def: pawn, count: 2 }], draw: 2 }),
    nz_white_promotion: S('白', 'プロモーション', '⬆️', 2, '自身の白のモンスターと相手のモンスターを1体ずつ選ぶ。バトルし、白のモンスターが勝ったなら+1/+2する',
      { promotionBattle: true }),
    nz_white_ten: F('白', '「天に届く白軍」', '🕊️', 8, 8, 8, 'このモンスターは破壊されるとき体力を2残し、踏みとどまる（2回まで）。ターン終了時アンタップする',
      { ward: true, revive: 2, reviveHp: 2, onTurnEnd: { readySelf: true } }),
    nz_white_banmen: S('白', '盤面掌握', '🧩', 5, '相手が攻撃しなかったターン、相手のランダムなモンスター1体に-1/-2する',
      { ifFoeDidntAttack: { buffRandomFoe: [-1, -2, 1] } }),
    nz_white_bobby: F('白', 'ボビー・フィッシャー', '🧠', 4, 4, 4, 'このモンスターがブロックしたとき相手のモンスターすべてに永続的に-1/-0する',
      { ward: true, onBlock: { buffAllFoe: [-1, 0] } }),
    nz_white_boris: F('白', 'ボリス・スパスキー', '🎓', 6, 3, 4, '防御時　バトルしているモンスターを破壊する。',
      { ward: true, onBlock: { destroyAttacker: true } }),
    nz_white_fischer: F('白', 'フィッシャー：隠遁時代', '🏝️', 3, 1, 2, '相手のターン中自分のモンスターは+2/+1する',
      { auraOppTurnBuff: [2, 1] }),
    nz_white_shatranji: F('白', 'シャトランジ', '🗺️', 5, 2, 3, '登場時　「白のポーン」「白のルーク」を1体ずつ出す',
      { fanfare: { summonDefs: [{ def: pawn, count: 1 }, { def: rook, count: 1 }] } }),
    nz_white_sennichite: F('白', '千日手', '♾️', 4, 2, 3, '登場時・死亡時　自身のリーダーを2回復する',
      { fanfare: { healLeader: 2 }, lastwords: { healLeader: 2 } }),
    nz_white_zanzon: F('白', '残存戦力', '📦', 7, 5, 5, '登場時　手札の最もコストが高い白のカードをコピーする',
      { fanfare: { copyHighestWhiteInHand: true } }),
    nz_white_ori: S('白', '白の檻', '🔲', 5, '次の相手のターン自分のリーダーはダメージを受けない', { shieldLeader: true }),
    nz_white_check: S('白', 'チェック', '✔️', 4, '次の相手のターン、相手はカードを3枚以上プレイできない', { playLimitFoeNextTurn: 2 }),
  };

  const data = { CARDS, ATTRS: Object.keys(COLORS) };
  if (typeof module !== 'undefined' && module.exports) module.exports = data;
  if (typeof window !== 'undefined') window.NAZOMENTS_CARDS = data;
})();
