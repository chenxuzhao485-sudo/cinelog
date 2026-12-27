// 依据获批 dictionary.json (2.0-draft.1) 编译。审核的是规则适用范围，
// 不代表任何影片已由人工确认。词义、门槛、映射改变时递增版本。
export const taxonomyVersion = "2.0.1";
export const dimensions = ["genre", "theme", "narrative", "plot", "experience", "warning"];

// 键、定义、中英文别名、最低证据分、判定策略、TMDB 类型 ID。
const definitions = [
  ["genre.action","以搏斗、追逐等动作场面为主要形式",["动作"],["action"],1,"tmdb_genre",28],
  ["genre.adventure","以进入未知环境和克服险阻为主要形式",["冒险"],["adventure"],1,"tmdb_genre",12],
  ["genre.comedy","以喜剧表达组织全片",["喜剧"],["comedy"],1,"tmdb_genre",35],
  ["genre.romance","以恋爱关系为主类型",["爱情"],["romance"],1,"tmdb_genre",10749],
  ["genre.drama","以人物冲突和戏剧发展为主类型",["剧情"],["drama"],1,"tmdb_genre",18],
  ["genre.scifi","以科学或技术假设展开",["科幻"],["science fiction","sci-fi"],1,"tmdb_genre",878],
  ["genre.fantasy","以超自然规则或幻想世界展开",["奇幻"],["fantasy"],1,"tmdb_genre",14],
  ["genre.horror","以引发恐惧为主类型",["恐怖"],["horror"],1,"tmdb_genre",27],
  ["genre.animation","以动画为表现媒介，独立于分库",["动画"],["animation"],1,"tmdb_genre",16],
  ["genre.crime","以犯罪活动或侦办为主类型",["犯罪"],["crime"],1,"tmdb_genre",80],
  ["genre.mystery","以谜团为主类型，不保证本格或反转",["悬疑"],["mystery"],1,"tmdb_genre",9648],
  ["genre.war","以战争为主要类型",["战争"],["war"],1,"tmdb_genre",10752],
  ["genre.history","以历史时期或事件为主类型",["历史"],["history"],1,"tmdb_genre",36],
  ["genre.documentary","非虚构纪实类型",["纪录片","纪录"],["documentary"],1,"tmdb_genre",99],
  ["genre.biography","聚焦真实人物生平，不能仅凭历史类型赋值",["传记"],["biography","biopic"],0.9,"manual_or_reviewed_keyword",null],
  ["genre.music","音乐或音乐人是主类型",["音乐"],["music"],1,"tmdb_genre",10402],
  ["genre.family","家庭向类型，不推导亲情主题或适龄性",["家庭"],["family"],1,"tmdb_genre",10751],
  ["genre.thriller","以危险或紧张情境为主类型",["惊悚"],["thriller"],1,"tmdb_genre",53],
  ["genre.western","西部片类型",["西部"],["western"],1,"tmdb_genre",37],
  ["genre.tv_movie","按电视电影发行类型标注",["电视电影"],["tv movie"],1,"tmdb_genre",10770],
  ["genre.action_adventure","剧集复合类型，不拆成两次命中",["动作冒险"],["action & adventure"],1,"tmdb_genre",10759],
  ["genre.scifi_fantasy","剧集复合类型，不确定具体分支",["科幻与奇幻"],["sci-fi & fantasy"],1,"tmdb_genre",10765],
  ["genre.war_politics","剧集复合类型，不自动产生政治主题",["战争与政治"],["war & politics"],1,"tmdb_genre",10768],
  ["genre.kids","面向儿童的剧集分类",["儿童"],["kids"],1,"tmdb_genre",10762],
  ["genre.news","新闻节目",["新闻"],["news"],1,"tmdb_genre",10763],
  ["genre.reality","真人秀节目",["真人秀"],["reality"],1,"tmdb_genre",10764],
  ["genre.soap","系列连续通俗剧",["肥皂剧"],["soap"],1,"tmdb_genre",10766],
  ["genre.talk","谈话节目",["脱口秀","访谈节目"],["talk"],1,"tmdb_genre",10767],
  ["theme.growth","人物心智成熟或改变",["成长","自我成长"],["coming of age","personal growth"],0.75,"keyword_or_context",null],
  ["theme.family","家庭成员之间的联结和责任",["亲情","家庭关系"],["family bonds","family relationships"],0.75,"keyword_or_context",null],
  ["theme.friendship","朋友间的信任与支持",["友情","友谊"],["friendship"],0.75,"keyword_or_context",null],
  ["theme.love","探讨爱恋与亲密关系",["爱情","爱恋"],["love","romantic love"],0.75,"keyword_or_context",null],
  ["theme.revenge","复仇动机或其代价",["复仇","报复"],["revenge","vengeance"],0.75,"keyword_or_context",null],
  ["theme.sacrifice","探讨为他人付出代价的价值",["牺牲","自我牺牲"],["self-sacrifice","sacrifice"],0.75,"keyword_or_context",null],
  ["theme.freedom","探讨自主选择和摆脱束缚",["自由","追求自由"],["freedom","liberty"],0.75,"keyword_or_context",null],
  ["theme.ai","探讨智能机器及人与技术的关系",["人工智能"],["artificial intelligence","AI"],0.75,"keyword_or_context",null],
  ["theme.apocalypse","文明终结及其后果",["末日","世界末日"],["apocalypse","end of the world"],0.75,"keyword_or_context",null],
  ["theme.war","战争对人或社会的影响",["战争","战争反思"],["war and humanity","cost of war"],0.75,"keyword_or_context",null],
  ["theme.politics","公共权力的运作与争夺",["政治","权力博弈"],["politics","power struggle"],0.75,"keyword_or_context",null],
  ["theme.class","阶层差异与社会流动",["社会阶层","阶级差异"],["social class","class divide"],0.75,"keyword_or_context",null],
  ["theme.education","教育制度或教与学的关系",["教育"],["education"],0.75,"keyword_or_context",null],
  ["theme.identity","自我或群体归属的追问",["身份认同","自我认同"],["personal identity","self-identity"],0.75,"keyword_or_context",null],
  ["theme.redemption","对过错的弥补及自我和解",["救赎","自我救赎"],["redemption"],0.75,"keyword_or_context",null],
  ["theme.loneliness","探讨人与他人的情感隔离",["孤独","孤独感"],["loneliness"],0.75,"keyword_or_context",null],
  ["theme.survival","极端条件下生存的选择",["生存","求生"],["survival"],0.75,"keyword_or_context",null],
  ["theme.grief","面对失去与哀悼的过程",["失去与哀悼","丧亲"],["grief","bereavement"],0.75,"keyword_or_context",null],
  ["theme.ambition","追逐成就及其代价",["野心","抱负"],["ambition"],0.75,"keyword_or_context",null],
  ["theme.justice","公平、法理或道德正当性",["正义","公平正义"],["justice"],0.75,"keyword_or_context",null],
  ["theme.environment","人与生态系统的关系",["环境保护","生态保护"],["environmental protection","conservation"],0.75,"keyword_or_context",null],
  ["theme.memory","时间观念与记忆对人生的影响",["记忆与时间","时间与记忆"],["memory and time"],0.75,"keyword_or_context",null],
  ["theme.art","创作冲动和艺术表达",["艺术创作","创作追求"],["artistic creation"],0.75,"keyword_or_context",null],
  ["narrative.linear","主线按事件顺序推进，不能由缺少倒叙词判定",["线性叙事","顺叙"],["linear narrative","chronological storytelling"],0.9,"structural_review",null],
  ["narrative.nonlinear","事件呈现次序被系统性打乱",["非线性叙事","非顺叙"],["nonlinear narrative","non-linear storytelling"],0.9,"structural_review",null],
  ["narrative.parallel","两条以上相对独立的故事线并行",["多线叙事","多线并进"],["multiple storylines","parallel narratives"],0.9,"structural_review",null],
  ["narrative.flashback","从后果切回较早事件构成关键结构",["倒叙","回叙"],["flashback structure"],0.9,"structural_review",null],
  ["narrative.ensemble","多个主体共同承载叙事，不按演员数推断",["群像","群像叙事"],["ensemble narrative"],0.9,"structural_review",null],
  ["narrative.growth","从初始状态经试炼走向成熟的故事弧",["成长叙事"],["coming-of-age arc"],0.9,"structural_review",null],
  ["narrative.journey","目标、启程及沿途试炼组织情节",["冒险旅程","旅程叙事"],["quest narrative","hero's journey"],0.9,"structural_review",null],
  ["narrative.locked_room","封闭条件下的不可能事件及其解释",["密室推理","密室谜案"],["locked room mystery","locked-room mystery"],0.9,"structural_review",null],
  ["narrative.unreliable","叙述者提供的信息被作品系统性质疑",["不可靠叙述","不可靠叙述者"],["unreliable narration","unreliable narrator"],0.9,"structural_review",null],
  ["narrative.multiple_twists","至少两次独立且改变核心解释的逆转",["多重反转","连续反转"],["multiple plot twists","repeated reversals"],0.9,"structural_review",null],
  ["narrative.open_ending","终局的关键问题有意悬置",["开放式结局","开放结局"],["open ending","open-ended conclusion"],0.9,"structural_review",null],
  ["narrative.information_gap","观众与角色的知识差异持续驱动叙事",["信息差","信息不对称"],["information asymmetry","information gap"],0.9,"structural_review",null],
  ["narrative.whodunit","围绕确认作案者身份组织线索",["凶手之谜","谁是凶手"],["whodunit","whodunit?"],0.9,"structural_review",null],
  ["narrative.fair_play","解答所需关键线索事先提供给观众",["本格推理","公平推理"],["fair-play mystery","fair play whodunit"],0.9,"structural_review",null],
  ["narrative.epic","以跨时代或宏观群体命运组织主要叙事",["宏大叙事","史诗叙事"],["epic narrative"],0.9,"structural_review",null],
  ["narrative.loop","重复时间段并在每轮改变信息或行动",["循环叙事","时间循环叙事"],["time loop narrative"],0.9,"structural_review",null],
  ["narrative.twist","关键揭示改变前文解释，不说明次数",["情节反转","反转"],["plot twist","story reversal"],0.9,"structural_review",null],
  ["narrative.twist_ending","终局才出现改变核心解释的揭示",["结尾反转","反转结局"],["twist ending"],0.9,"structural_review",null],
  ["plot.betrayal","人物背弃明确的信任关系",["背叛","背信"],["betrayal","treachery"],0.8,"keyword_or_context",null],
  ["plot.accident","非预期事故改变情节",["意外","事故"],["accident","mishap"],0.8,"keyword_or_context",null],
  ["plot.conspiracy","多人秘密策划行动",["阴谋","密谋"],["conspiracy","secret plot"],0.8,"keyword_or_context",null],
  ["plot.disappearance","重要人物下落不明",["失踪","失踪者"],["disappearance","missing person"],0.8,"keyword_or_context",null],
  ["plot.kidnapping","非法控制或掳走人物",["绑架","劫持人质"],["kidnapping","abduction"],0.8,"keyword_or_context",null],
  ["plot.car_crash","汽车碰撞事故",["车祸","交通碰撞"],["car crash","car accident"],0.8,"keyword_or_context",null],
  ["plot.inheritance","因继承引发争夺",["遗产争夺","争夺遗产"],["inheritance dispute","fight over inheritance"],0.8,"keyword_or_context",null],
  ["plot.secret_identity","角色刻意隐藏身份",["秘密身份","隐藏身份"],["secret identity","hidden identity"],0.8,"keyword_or_context",null],
  ["plot.competition","人物为同一目标展开竞争",["竞争","竞赛"],["competition","rivalry"],0.8,"keyword_or_context",null],
  ["plot.exploration","进入未知环境或探索未知对象",["探索","探险"],["exploration","expedition"],0.8,"keyword_or_context",null],
  ["plot.rescue","采取行动使他人脱险",["救援","营救"],["rescue","rescue mission"],0.8,"keyword_or_context",null],
  ["plot.disaster","大规模灾害改变局势",["灾难","灾害"],["disaster","catastrophe"],0.8,"keyword_or_context",null],
  ["plot.sacrifice","发生为他人主动承担损失的行动",["牺牲行为","舍己救人"],["act of sacrifice","sacrificial act"],0.8,"keyword_or_context",null],
  ["plot.deception","有意向他人提供错误信息",["欺骗","欺瞒"],["deception","deceit"],0.8,"keyword_or_context",null],
  ["plot.investigation","围绕事实展开持续调查，区分行业语境",["调查","查案"],["investigation","criminal investigation"],0.8,"keyword_or_context",null],
  ["plot.murder","出现谋杀案件，不推导血腥程度",["谋杀","凶杀"],["murder","homicide"],0.8,"keyword_or_context",null],
  ["plot.murder_mystery","待解的谋杀案，不推导公平推理",["谋杀谜案","谋杀之谜"],["murder mystery"],0.8,"keyword_or_context",null],
  ["plot.alibi","角色构造不在场证明",["构造不在场证明","制造不在场证明"],["alibi construction"],0.8,"keyword_or_context",null],
  ["plot.false_accusation","人物遭到错误指控",["被诬告","遭诬告"],["falsely accused","false accusation"],0.8,"keyword_or_context",null],
  ["plot.stranded","因环境或事件滞留",["受困","被困"],["stranded","marooned"],0.8,"keyword_or_context",null],
  ["plot.secret","重要事实被隐瞒，不推导情节反转",["隐藏的真相","隐瞒真相"],["hidden truth","concealed truth"],0.8,"keyword_or_context",null],
  ["plot.time_travel","角色跨越不同时间点",["时间旅行","时空穿越"],["time travel"],0.8,"keyword_or_context",null],
  ["plot.reunion","长期分离的人物再次相遇",["重逢","团聚"],["reunion"],0.8,"keyword_or_context",null],
  ["plot.performance","角色在舞台上演出",["舞台演出","登台表演"],["stage performance"],0.8,"keyword_or_context",null],
  ["plot.heist","围绕夺取财物展开行动",["劫案","策划盗窃"],["heist"],0.8,"keyword_or_context",null],
  ["experience.pace.rapid","事件几乎持续高速推进",["极快","快节奏"],["very fast-paced","breakneck pace"],0.8,"experience_review",null],
  ["experience.pace.tight","推进集中且少有冗余",["紧凑","节奏紧凑"],["tight pacing","brisk pacing"],0.8,"experience_review",null],
  ["experience.pace.moderate","节奏均衡，由评价证据确认",["适中","节奏适中"],["moderate pacing"],0.8,"experience_review",null],
  ["experience.pace.slow","较长铺陈后逐步发力",["慢热","慢燃"],["slow burn","slow-burn"],0.8,"experience_review",null],
  ["experience.emotion.light","观看负担较轻",["轻松","轻快"],["lighthearted","light-hearted"],0.8,"experience_review",null],
  ["experience.emotion.healing","观看带来安抚感",["治愈","疗愈"],["healing","iyashikei"],0.8,"experience_review",null],
  ["experience.emotion.bleak","观感持续沉重受压",["压抑","沉重"],["oppressive","bleak"],0.8,"experience_review",null],
  ["experience.emotion.sad","观感偏哀伤",["悲伤","催泪"],["sad","tearjerker"],0.8,"experience_review",null],
  ["experience.emotion.fired","观看使人振奋昂扬",["热血","振奋"],["rousing","exhilarating"],0.8,"experience_review",null],
  ["experience.emotion.romantic","亲密氛围引发浪漫情绪",["浪漫","浪漫感"],["romantic mood"],0.8,"experience_review",null],
  ["experience.emotion.tense","持续感到紧张或不安",["紧张","心理紧张感"],["tension","psychological tension"],0.8,"experience_review",null],
  ["experience.emotion.awe","强烈震撼或敬畏感",["震撼","震撼感"],["awe-inspiring","impactful"],0.8,"experience_review",null],
  ["experience.story.puzzle","需要主动整合复杂信息",["烧脑","思维挑战"],["mind-bending","cerebral"],0.8,"experience_review",null],
  ["experience.story.immersive","易投入故事环境与情境",["沉浸","沉浸感"],["immersive","immersion"],0.8,"experience_review",null],
  ["experience.story.suspense","强烈期待后续揭示",["悬念强","悬念感强"],["suspenseful","strong suspense"],0.8,"experience_review",null],
  ["experience.story.emotional","情感共鸣强烈",["情感浓厚","情感冲击"],["emotionally powerful","emotional impact"],0.8,"experience_review",null],
  ["experience.story.world","设定规模和系统性带来宏大感",["世界观宏大","宏大世界观"],["expansive worldbuilding","vast world"],0.8,"experience_review",null],
  ["experience.story.humor","实际表现带来幽默观感",["幽默","诙谐"],["humorous","witty"],0.8,"experience_review",null],
  ["warning.nudity","画面出现身体裸露",["裸露","裸体画面"],["nudity"],1,"warning_review",null],
  ["warning.sexual_scenes","出现性行为场景，独立于裸露",["性场景","性行为场面"],["sex scene","sexual scenes"],1,"warning_review",null],
  ["warning.violence","表现暴力行为",["暴力","暴力场面"],["violence"],1,"warning_review",null],
  ["warning.gore","明确的血腥或肢体损伤画面",["血腥","血腥画面"],["gore","graphic blood"],1,"warning_review",null],
  ["warning.suicide","出现自杀相关描写或讨论",["自杀","自杀相关"],["suicide"],1,"warning_review",null],
  ["warning.mental_health","作品涉及相关议题，不对角色作诊断",["精神疾病相关","精神障碍相关"],["mental illness","mental disorders"],1,"warning_review",null],
  ["warning.split_personality","按用户用语标注相关描写，不等同于医学诊断",["人格分裂相关","多重人格题材"],["split personality"],1,"warning_review",null],
  ["warning.dissociative_identity","明确涉及该术语的作品内容，独立记录",["分离性身份障碍相关"],["dissociative identity disorder"],1,"warning_review",null],
  ["warning.amnesia","涉及记忆丧失",["失忆","记忆丧失"],["amnesia","memory loss"],1,"warning_review",null],
  ["warning.hallucination","有幻觉相关描写",["幻觉","幻觉相关"],["hallucination","hallucinations"],1,"warning_review",null],
  ["warning.custom","仅作模板，创建时另分配稳定标识与判据",["自定义预警"],["custom warning"],1,"warning_review",null],
];

// 前 62 条来自设计稿，随后为从 TMDB 元数据核对的同义词及直接词义。
// ? 仅为候选证据。空目标保留歧义、低价值或不宜推断的原词。
const bindings = [
  [378,"prison",[]],
  [1326,"infidelity",[]],
  [1284,"identity",[]],
  [351,"poison",[]],
  [703,"detective",[]],
  [10326,"morgue",[]],
  [9016,"femme fatale",[]],
  [9673,"love",["?theme.love"]],
  [9748,"revenge",["theme.revenge"]],
  [9826,"murder",["plot.murder"]],
  [156091,"missing person",["plot.disappearance"]],
  [197582,"mysterious",[]],
  [107,"barcelona, spain",[]],
  [4480,"businessman",[]],
  [769,"falsely accused",["plot.false_accusation"]],
  [157292,"manipulative lover",[]],
  [174089,"unreliable narrator",["?narrative.unreliable"]],
  [180724,"hidden truth",["plot.secret"]],
  [207525,"grieving father",[]],
  [207898,"accused of murder",[]],
  [226302,"mountain resort",[]],
  [236429,"locked room mystery",["?narrative.locked_room"]],
  [274297,"defense lawyer",[]],
  [350231,"psychological tension",["?experience.emotion.tense"]],
  [372337,"alibi construction",["plot.alibi"]],
  [549,"prostitute",[]],
  [1563,"prisoner",[]],
  [6259,"psychopath",[]],
  [1197,"nevada",[]],
  [2217,"rain",[]],
  [2669,"motel",[]],
  [3694,"weather",[]],
  [8440,"ex-cop",[]],
  [9743,"stranded",["plot.stranded"]],
  [10714,"serial killer",[]],
  [12339,"slasher",[]],
  [12565,"psychological thriller",[]],
  [12570,"whodunit",["?narrative.whodunit"]],
  [14527,"storm",[]],
  [15106,"psychiatrist",[]],
  [15234,"convict",[]],
  [18171,"thunderstorm",[]],
  [156507,"rainstorm",[]],
  [156761,"split personality",["?warning.split_personality"]],
  [197708,"mental disorders",["?warning.mental_health"]],
  [207046,"murder mystery",["plot.murder_mystery"]],
  [212803,"dissociative identity disorder",["?warning.dissociative_identity"]],
  [238467,"isolated place",[]],
  [389811,"déception",[]],
  [9758,"deception",["plot.deception"]],
  [5340,"investigation",["plot.investigation"]],
  [157241,"criminal investigation",["plot.investigation"]],
  [381354,"whodunit?",["?narrative.whodunit"]],
  [193110,"locked room",[]],
  [275311,"plot twist",["?narrative.twist"]],
  [326438,"twist ending",["?narrative.twist_ending"]],
  [316332,"mystery",[]],
  [190621,"mystery writer",[]],
  [322079,"密室逃脱",[]],
  [335021,"反转",["?narrative.twist"]],
  [324238,"欺骗",["plot.deception"]],
  [386101,"财经调查",[]],
  [310,"artificial intelligence (a.i.)",["theme.ai"]],
  [970,"parent child relationship",["theme.family"]],
  [1430,"self sacrifice",["plot.sacrifice","?theme.sacrifice"]],
  [1930,"kidnapping",["plot.kidnapping"]],
  [1963,"expedition",["plot.exploration"]],
  [3734,"ambition",["theme.ambition"]],
  [4379,"time travel",["plot.time_travel"]],
  [4458,"post-apocalyptic future",["theme.apocalypse"]],
  [9957,"loneliness",["theme.loneliness"]],
  [10051,"heist",["plot.heist"]],
  [10084,"rescue",["plot.rescue"]],
  [10235,"family relationships",["theme.family"]],
  [10349,"survival",["theme.survival"]],
  [10941,"disappearance",["plot.disappearance"]],
  [11107,"rescue mission",["plot.rescue"]],
  [14514,"class differences",["theme.class"]],
  [15354,"struggle for survival",["theme.survival"]],
  [209374,"hero's journey",["?narrative.journey"]],
  [221536,"exploring",["plot.exploration"]],
  [240237,"mother son relationship",["theme.family"]],
  [240303,"father daughter relationship",["theme.family"]],
  [240315,"mother daughter relationship",["theme.family"]],
  [320420,"hilarious",["?experience.story.humor"]],
  [323809,"depressing",["?experience.emotion.bleak"]],
  [325784,"comforting",["?experience.emotion.healing"]],
  [373544,"freedom quest",["theme.freedom"]],
];

const genres = {
  movie: new Set([28,12,16,35,80,99,18,10751,14,36,27,10402,9648,10749,878,10770,53,10752,37]),
  tv: new Set([10759,16,35,80,99,18,10751,10762,9648,10763,10764,10765,10766,10767,10768,37]),
};

export const tags = definitions.map(([tagId, definition, zh, en, confidenceFloor, policy, genreId]) =>
  Object.freeze({ tagId, dimension:tagId.split(".")[0], definition, zh:Object.freeze(zh),
    en:Object.freeze(en), confidenceFloor, policy, genreId, template:tagId === "warning.custom" }));
const byTag = new Map(tags.map(t => [t.tagId, t]));
const byGenre = new Map(tags.filter(t => t.genreId).map(t => [t.genreId, t]));
const byId = new Map();
const normalize = text => String(text ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const aliases = new Map();
for (const tag of tags) {
  for (const name of [...tag.zh, ...tag.en]) {
    const key = normalize(name);
    if (!aliases.has(key)) aliases.set(key, new Set());
    aliases.get(key).add(tag);
  }
}

for (const [id, name, targets] of bindings) {
  if (byId.has(id)) throw new Error("重复关键词 ID " + id);
  const rules = targets.map(target => {
    const tag = byTag.get(target.replace(/^\?/, ""));
    if (!tag || tag.template) throw new Error("非法标签 " + target);
    const needsReview = target.startsWith("?") || !["theme", "plot"].includes(tag.dimension);
    return Object.freeze({ tag, needsReview });
  });
  byId.set(id, { name, rules:Object.freeze(rules) });
}

export const tagById = key => byTag.get(key);
// 仅直接映射可用于替换现有的关键词召回页。待核和预警映射始终不参与。
export function recallKeyword(tagId) {
  for (const [id,row] of byId) {
    if (row.rules.some(r=>!r.needsReview && r.tag.tagId===tagId)) return id;
  }
}
export function genreTag(type, id) {
  return genres[type]?.has?.(id) ? byGenre.get(id) : undefined;
}

// 名称索引供本地双语查询。相同词义跨维度时要求调用者消歧，不能猜测未知 ID。
export function resolveAlias(name, dimension) {
  return [...(aliases.get(normalize(name)) || [])].filter(t => !dimension || t.dimension === dimension);
}

export function matchKeyword({ id, name }) {
  const row = byId.get(id);
  if (!row) return { status:"unmapped", rules:[] };
  const term = normalize(name);
  if (term && term !== normalize(row.name) &&
      !row.rules.some(({tag}) => resolveAlias(term, tag.dimension).includes(tag))) {
    return { status:"conflict", rules:[] };
  }
  return { status:row.rules.length ? "mapped" : "raw_only", rules:row.rules };
}
