/**
 * 真题单元 → 题库考点的映射表。
 *
 * 为什么要这张表：历年真题库里存的是「考卷结构」（考试局 / 科目 / 单元 / 历年考季），
 * 而题库存的是「题目」（带考纲标签）。要「按真题出模拟卷」，就得先把
 * 「这套真题考的是哪些考点」翻译成「题库里哪些题对应这些考点」。
 *
 * ⚠️ 这张表是**人工维护的显式映射**，不是靠字符串猜的：
 *   · 标签没有语义的单元（例如 Edexcel 物理的 Unit 1~6，label 就叫 "Unit 1"）
 *     一律**不登记** —— 宁可说「这套卷组不了」，也不要抽一堆不相干的题凑一卷。
 *   · 每条登记的 tags 都必须在 SYLLABUS_TOPICS 的闭集里，否则抽出来的题
 *     无法通过题库的 syllabus 校验。
 *
 * 数据来源：各考试局公布的单元大纲名称（纯数/力学/微积分 AB…），
 * 与题库闭集里的考点名一一对齐。
 */
import type { ExamSystem } from '@/types/questionBank';

/** 一个真题单元的组卷坐标 */
export interface PaperExamBinding {
  /** 题库体系 */
  examSystem: ExamSystem;
  /** 题库里的学科名（必须在 SUBJECTS_BY_EXAM[examSystem] 里） */
  subject: string;
  /** 该真题单元覆盖的题库考点（必须在 SYLLABUS_TOPICS[`${examSystem}:${subject}`] 里） */
  tags: string[];
}

/** 坐标：${boardId}/${subjectId}/${unitBase} */
export const unitKey = (boardId: string, subjectId: string, unitBase: string) =>
  `${boardId}/${subjectId}/${unitBase}`;

/* ---- Edexcel 数学：纯数 / 进阶纯数 / 力学 / 决策 ---- */
const EDEXCEL_PURE_1 = [
  'algebra and functions',
  'coordinate geometry',
  'sequences and series',
  'differentiation',
  'integration',
  'trigonometry',
  'exponentials and logarithms',
  'proof'
];
const EDEXCEL_MECH = ['kinematics', 'forces and equilibrium'];

/* ---- AQA 数学：纯数 / 力学 / 统计 ---- */
const AQA_PURE_1 = EDEXCEL_PURE_1;

/* ---- AP：微积分 / 统计 / 物理 / 化学 / 生物 ---- */
const AP_CALCULUS = [
  'limits and continuity',
  'differentiation',
  'applications of derivatives',
  'integration',
  'fundamental theorem of calculus',
  'differential equations',
  'sequences and series',
  'parametric and polar curves',
  'vector-valued functions',
  'numerical approximations'
];

/* ---- CAIE（剑桥国际）----
 *
 * 卷名不是自造的：每个单元组的 label 来自 CAIE 官方 PDF 封面
 * （9709/11 = "Paper 1 Pure Mathematics 1"、9702/31 = "Paper 3 Advanced Practical
 * Skills 1"…），组件号第 1 位就是 CAIE 印刷卷号，第 2 位区分组件/考季变体。
 * 下面的 tags 全部取自 SYLLABUS_TOPICS 的闭集。
 */
const CAIE_PURE_1 = [
  'algebra and functions',
  'coordinate geometry',
  'sequences and series',
  'differentiation',
  'integration',
  'trigonometry',
  'exponentials and logarithms',
  'proof'
];
const CAIE_PURE_2 = [...CAIE_PURE_1, 'vectors'];
const CAIE_MECH = ['kinematics', 'forces and equilibrium'];
const CAIE_STATS = ['probability and distributions'];

/* A Level 物理：闭集里的 8 个考点（P1 单项选择覆盖全卷） */
const CAIE_PHYSICS_ALL = [
  'mechanics',
  'materials',
  'waves',
  'electricity',
  'fields',
  'nuclear physics',
  'thermal physics',
  'circular motion'
];
/* A Level 化学 / 生物闭集 */
const CAIE_CHEM_ALL = [
  'atomic structure',
  'bonding',
  'equilibrium',
  'kinetics',
  'redox',
  'organic chemistry',
  'periodicity',
  'thermodynamics'
];
const CAIE_BIO_ALL = [
  'cell structure',
  'biological molecules',
  'enzymes',
  'genetics',
  'photosynthesis',
  'respiration',
  'homeostasis'
];
/* IGCSE 闭集：题库没有「核心/扩展」「计算器/非计算器」这种层级标签，
 * 所以同一个科目的几张卷只能共用同一组考点 —— 这是闭集粒度的限制，不是漏映射。 */
const CAIE_IGCSE_MATH_ALL = [
  'number',
  'algebra',
  'algebraic manipulation',
  'geometry',
  'mensuration',
  'trigonometry',
  'statistics',
  'probability',
  'ratio and proportion',
  'graphs of functions'
];
const CAIE_IGCSE_PHYSICS_ALL = [
  'forces and motion',
  'energy',
  'waves',
  'electricity',
  'magnetism',
  'thermal physics',
  'light',
  'radioactivity'
];
const CAIE_IGCSE_CHEM_ALL = [
  'atomic structure',
  'bonding',
  'stoichiometry',
  'acids and bases',
  'rates of reaction',
  'electrolysis',
  'organic chemistry',
  'periodic table'
];
const CAIE_IGCSE_BIO_ALL = [
  'cell structure',
  'enzymes',
  'photosynthesis',
  'transport in plants',
  'human nutrition',
  'respiration',
  'homeostasis',
  'inheritance'
];

/* ── 2026-12-08 新收录的 CAIE 科目（索引由实测存在性派生，见 .tools/build-papers-index.mjs）
 *
 * 每个常量的取值 = src/types/questionBank.ts 里该 (体系, 学科) 的 SYLLABUS_TOPICS 闭集，
 * **逐字复制**，不是手抄近似：闭集变了这里会立刻被门禁 H4 打红。
 */
const CAIE_ALEVEL_ECON_ALL = [
  'demand and supply',
  'elasticity',
  'market failure',
  'macroeconomic objectives',
  'fiscal and monetary policy',
  'exchange rates'
];
const CAIE_ALEVEL_GEO_ALL = [
  'tectonics',
  'coasts',
  'hydrology',
  'population change',
  'globalisation',
  'urban environments'
];
const CAIE_ALEVEL_PSY_ALL = [
  'memory',
  'attachment',
  'social influence',
  'research methods',
  'cognition',
  'psychopathology',
  'learning'
];
const CAIE_ALEVEL_CS_ALL = [
  'data structures',
  'algorithms',
  'programming',
  'computer architecture',
  'databases',
  'networks'
];
const CAIE_ALEVEL_ENG_ALL = [
  'text analysis',
  'language and gender',
  'child language acquisition',
  'discourse',
  'phonetics'
];
const CAIE_IGCSE_ECON_ALL = [
  'basic economic problem',
  'demand and supply',
  'market equilibrium',
  'elasticity',
  'money and banking',
  'international trade'
];
const CAIE_IGCSE_EFL_ALL = [
  'reading comprehension',
  'summary',
  'directed writing',
  'composition',
  'grammar and punctuation'
];
const CAIE_IGCSE_GEO_ALL = [
  'map skills',
  'rivers and coasts',
  'weather and climate',
  'population',
  'urbanisation',
  'economic development'
];
const CAIE_IGCSE_HIST_ALL = [
  'source analysis',
  'the twentieth century',
  'international relations',
  'cause and consequence'
];
const CAIE_IGCSE_CS_ALL = [
  'algorithms',
  'programming',
  'data representation',
  'computer systems',
  'networks',
  'databases'
];
const CAIE_IGCSE_BUS_ALL = [
  'business activity',
  'marketing',
  'operations',
  'finance',
  'human resources'
];

/* ── IB（2026-12-03）──
   数据来源：pastpaperprep.com 的页面索引（不是 PDF 直链，papers.json 里 ms 刻意留空）。
   IB 的考纲颗粒度和别家不一样：Paper 1/2 覆盖整门课，Paper 3 只出高阶拓展题，
   所以 P1/P2 映射全考纲，P3 只映射高阶那几块 —— 这不是「抽到就完事」的近似，是 IB 的实际结构。 */
const IB_AA_ALL = [
  'algebra',
  'functions',
  'sequences and series',
  'complex numbers',
  'vectors',
  'trigonometry',
  'statistics',
  'probability',
  'calculus',
  'proof',
  'binomial theorem',
  'geometry'
];
/** AA HL 的 Paper 3：两道拓展长题，只落在高阶内容上 */
const IB_AA_P3 = ['complex numbers', 'vectors', 'proof', 'calculus', 'statistics', 'probability'];
const IB_PHYS_ALL = [
  'mechanics',
  'thermal physics',
  'waves',
  'electricity and magnetism',
  'circular motion',
  'atomic and nuclear physics',
  'energy production'
];

/**
 * 显式映射表。
 * ⚠️ 只登记「单元名能唯一确定考点范围」的条目 —— 见文件头说明。
 */
export const PAPER_EXAM_BINDINGS: Record<string, PaperExamBinding> = {  /* ── Edexcel 数学 ── */
  'edexcel/maths/P1': { examSystem: 'alevel', subject: 'mathematics', tags: EDEXCEL_PURE_1 },
  'edexcel/maths/P2': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: [...EDEXCEL_PURE_1, 'vectors', 'probability and distributions']
  },
  'edexcel/maths/P3': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: [...EDEXCEL_PURE_1, 'vectors']
  },
  'edexcel/maths/F1': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: ['algebra and functions', 'proof', 'trigonometry', 'exponentials and logarithms']
  },
  'edexcel/maths/F2': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: ['algebra and functions', 'proof', 'trigonometry']
  },
  'edexcel/maths/F3': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: ['algebra and functions', 'sequences and series', 'trigonometry', 'integration']
  },
  'edexcel/maths/M1': { examSystem: 'alevel', subject: 'mathematics', tags: EDEXCEL_MECH },
  'edexcel/maths/M2': { examSystem: 'alevel', subject: 'mathematics', tags: EDEXCEL_MECH },
  'edexcel/maths/M3': { examSystem: 'alevel', subject: 'mathematics', tags: EDEXCEL_MECH },
  'edexcel/maths/D1': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: ['probability and distributions']
  },

  /* ── AQA 数学 ── */
  'aqa/maths/P1': { examSystem: 'alevel', subject: 'mathematics', tags: AQA_PURE_1 },
  'aqa/maths/P2': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: [...AQA_PURE_1, 'vectors', 'probability and distributions']
  },
  'aqa/maths/M2': { examSystem: 'alevel', subject: 'mathematics', tags: EDEXCEL_MECH },
  'aqa/maths/S2': {
    examSystem: 'alevel',
    subject: 'mathematics',
    tags: ['probability and distributions']
  },

  /* ── AP 数学与计算机 ── */
  'ap/math-cs/AB': { examSystem: 'ap', subject: 'calculus', tags: AP_CALCULUS },
  'ap/math-cs/BC': { examSystem: 'ap', subject: 'calculus', tags: AP_CALCULUS },
  'ap/math-cs/STAT': { examSystem: 'ap', subject: 'statistics', tags: [
    'describing data',
    'probability',
    'random variables',
    'sampling distributions',
    'confidence intervals',
    'significance tests',
    'regression',
    'experimental design'
  ] },
  'ap/math-cs/CSA': { examSystem: 'ap', subject: 'computer-science-a', tags: [
    'primitive types',
    'objects and classes',
    'arrays and arraylists',
    'recursion',
    'sorting and searching',
    'inheritance'
  ] },

  /* ── AP 科学 ── */
  'ap/science/PHY1': { examSystem: 'ap', subject: 'physics-1', tags: [
    'kinematics',
    'dynamics',
    'circular motion',
    'energy',
    'momentum',
    'simple harmonic motion',
    'rotational motion',
    'waves and sound'
  ] },
  'ap/science/PHY2': { examSystem: 'ap', subject: 'physics-2', tags: [
    'fluids',
    'thermodynamics',
    'electrostatics',
    'circuits',
    'optics',
    'modern physics'
  ] },
  'ap/science/PHY-C': { examSystem: 'ap', subject: 'physics-2', tags: [
    'fluids',
    'thermodynamics',
    'electrostatics',
    'circuits',
    'optics',
    'modern physics'
  ] },
  'ap/science/CHEM': { examSystem: 'ap', subject: 'chemistry', tags: [
    'atomic structure',
    'chemical bonding',
    'stoichiometry',
    'thermochemistry',
    'equilibrium',
    'acids and bases',
    'kinetics',
    'electrochemistry'
  ] },
  'ap/science/BIO': { examSystem: 'ap', subject: 'biology', tags: [
    'cell structure',
    'cellular energetics',
    'heredity',
    'gene expression',
    'evolution',
    'ecology',
    'homeostasis'
  ] },

  /* ── CAIE（剑桥国际）──
   *
   * 单元键 = cie/{科目 id}/P{卷号}。卷号取组件号第 1 位（9709/11 → P1 = "Pure Mathematics 1"）。
   *
   * ⚠️ 刻意**不登记**的单元：
   *   · P3「高级实验技能」与 P5「计划、分析与评价」（A Level 科学）
   *   · P5「实验测试」与 P6「实验替代题」（IGCSE 科学）
   * 这些卷考的是实验方法与实验设计，而题库闭集里**没有**对应的考点标签
   * （alevel:physics / alevel:chemistry / alevel:biology / igcse:* 的闭集都没有
   * "experimental design"）。按本文件头的规矩，宁可说「这套卷组不了」，
   * 也不要抽一堆不相干的题凑一卷。
   */

  /* 9709 A Level 数学 */
  'cie/maths/P1': { examSystem: 'alevel', subject: 'mathematics', tags: CAIE_PURE_1 },
  'cie/maths/P2': { examSystem: 'alevel', subject: 'mathematics', tags: CAIE_PURE_2 },
  'cie/maths/P3': { examSystem: 'alevel', subject: 'mathematics', tags: CAIE_PURE_2 },
  'cie/maths/P4': { examSystem: 'alevel', subject: 'mathematics', tags: CAIE_MECH },
  'cie/maths/P5': { examSystem: 'alevel', subject: 'mathematics', tags: CAIE_STATS },
  'cie/maths/P6': { examSystem: 'alevel', subject: 'mathematics', tags: CAIE_STATS },
  'cie/maths/P7': { examSystem: 'alevel', subject: 'mathematics', tags: CAIE_STATS },

  /* 9702 A Level 物理 */
  'cie/physics/P1': { examSystem: 'alevel', subject: 'physics', tags: CAIE_PHYSICS_ALL },
  'cie/physics/P2': { examSystem: 'alevel', subject: 'physics', tags: [
    'mechanics',
    'waves',
    'electricity',
    'thermal physics',
    'circular motion'
  ] },
  'cie/physics/P4': { examSystem: 'alevel', subject: 'physics', tags: [
    'mechanics',
    'circular motion',
    'fields',
    'nuclear physics',
    'electricity',
    'thermal physics'
  ] },

  /* 9701 A Level 化学 */
  'cie/chemistry/P1': { examSystem: 'alevel', subject: 'chemistry', tags: CAIE_CHEM_ALL },
  'cie/chemistry/P2': { examSystem: 'alevel', subject: 'chemistry', tags: [
    'atomic structure',
    'bonding',
    'periodicity',
    'organic chemistry'
  ] },
  'cie/chemistry/P4': { examSystem: 'alevel', subject: 'chemistry', tags: [
    'equilibrium',
    'kinetics',
    'redox',
    'thermodynamics',
    'organic chemistry'
  ] },

  /* 9700 A Level 生物 */
  'cie/biology/P1': { examSystem: 'alevel', subject: 'biology', tags: CAIE_BIO_ALL },
  'cie/biology/P2': { examSystem: 'alevel', subject: 'biology', tags: [
    'cell structure',
    'biological molecules',
    'enzymes',
    'photosynthesis',
    'respiration'
  ] },
  'cie/biology/P4': { examSystem: 'alevel', subject: 'biology', tags: [
    'homeostasis',
    'genetics',
    'cell structure',
    'biological molecules',
    'enzymes'
  ] },

  /* 0580 IGCSE 数学 */
  'cie/igcse-maths/P1': { examSystem: 'igcse', subject: 'mathematics', tags: CAIE_IGCSE_MATH_ALL },
  'cie/igcse-maths/P2': { examSystem: 'igcse', subject: 'mathematics', tags: CAIE_IGCSE_MATH_ALL },
  'cie/igcse-maths/P3': { examSystem: 'igcse', subject: 'mathematics', tags: CAIE_IGCSE_MATH_ALL },
  'cie/igcse-maths/P4': { examSystem: 'igcse', subject: 'mathematics', tags: CAIE_IGCSE_MATH_ALL },

  /* 0625 IGCSE 物理 */
  'cie/igcse-physics/P1': { examSystem: 'igcse', subject: 'physics', tags: CAIE_IGCSE_PHYSICS_ALL },
  'cie/igcse-physics/P2': { examSystem: 'igcse', subject: 'physics', tags: CAIE_IGCSE_PHYSICS_ALL },
  'cie/igcse-physics/P3': { examSystem: 'igcse', subject: 'physics', tags: CAIE_IGCSE_PHYSICS_ALL },
  'cie/igcse-physics/P4': { examSystem: 'igcse', subject: 'physics', tags: CAIE_IGCSE_PHYSICS_ALL },

  /* 0620 IGCSE 化学 */
  'cie/igcse-chemistry/P1': { examSystem: 'igcse', subject: 'chemistry', tags: CAIE_IGCSE_CHEM_ALL },
  'cie/igcse-chemistry/P2': { examSystem: 'igcse', subject: 'chemistry', tags: CAIE_IGCSE_CHEM_ALL },
  'cie/igcse-chemistry/P3': { examSystem: 'igcse', subject: 'chemistry', tags: CAIE_IGCSE_CHEM_ALL },
  'cie/igcse-chemistry/P4': { examSystem: 'igcse', subject: 'chemistry', tags: CAIE_IGCSE_CHEM_ALL },

  /* 0610 IGCSE 生物 */
  'cie/igcse-biology/P1': { examSystem: 'igcse', subject: 'biology', tags: CAIE_IGCSE_BIO_ALL },
  'cie/igcse-biology/P2': { examSystem: 'igcse', subject: 'biology', tags: CAIE_IGCSE_BIO_ALL },
  'cie/igcse-biology/P3': { examSystem: 'igcse', subject: 'biology', tags: CAIE_IGCSE_BIO_ALL },
  'cie/igcse-biology/P4': { examSystem: 'igcse', subject: 'biology', tags: CAIE_IGCSE_BIO_ALL },

  /* ── 2026-12-08 新收录的 CAIE 科目 ──
   *
   * 映射依据：CAIE 每科 Paper 1/2/3 的**卷名能唯一确定科目**，
   * 但题库闭集的粒度是「一科一桶」，拆不到卷内 ⇒ 同一科目的几张卷共用一组考点。
   * 这与既有 IGCSE 条目是同一口径（见文件头「闭集粒度的限制」那段）。
   * ⚠️ 这些学科在内置题库里目前**各只有 1 道自编示例题** ⇒ 组出来的模拟卷很短，
   *    卷面会如实显示缺口（shortage）。这是题库存量事实，不是映射错���。 */
  'cie/economics/P1': { examSystem: 'alevel', subject: 'economics', tags: CAIE_ALEVEL_ECON_ALL },
  'cie/economics/P2': { examSystem: 'alevel', subject: 'economics', tags: CAIE_ALEVEL_ECON_ALL },
  'cie/economics/P3': { examSystem: 'alevel', subject: 'economics', tags: CAIE_ALEVEL_ECON_ALL },
  'cie/geography/P1': { examSystem: 'alevel', subject: 'geography', tags: CAIE_ALEVEL_GEO_ALL },
  'cie/geography/P2': { examSystem: 'alevel', subject: 'geography', tags: CAIE_ALEVEL_GEO_ALL },
  'cie/geography/P3': { examSystem: 'alevel', subject: 'geography', tags: CAIE_ALEVEL_GEO_ALL },
  'cie/psychology/P1': { examSystem: 'alevel', subject: 'psychology', tags: CAIE_ALEVEL_PSY_ALL },
  'cie/psychology/P2': { examSystem: 'alevel', subject: 'psychology', tags: CAIE_ALEVEL_PSY_ALL },
  'cie/psychology/P3': { examSystem: 'alevel', subject: 'psychology', tags: CAIE_ALEVEL_PSY_ALL },
  'cie/computer-science/P1': { examSystem: 'alevel', subject: 'computer-science', tags: CAIE_ALEVEL_CS_ALL },
  'cie/computer-science/P2': { examSystem: 'alevel', subject: 'computer-science', tags: CAIE_ALEVEL_CS_ALL },
  'cie/english-language/P1': { examSystem: 'alevel', subject: 'english-language', tags: CAIE_ALEVEL_ENG_ALL },
  'cie/english-language/P2': { examSystem: 'alevel', subject: 'english-language', tags: CAIE_ALEVEL_ENG_ALL },
  'cie/english-language/P3': { examSystem: 'alevel', subject: 'english-language', tags: CAIE_ALEVEL_ENG_ALL },
  /* 8693 = 2002–2013 的旧 syllabus（A Level 英语语言），2014 起由 9093 取代。
     闭集是**同一学科**（alevel:english-language）⇒ 用同一组 tags；
     旧大纲与现大纲的卷面差异不体现在闭集粒度上（闭集只有 5 个 topic）。 */
  'cie/english-language-legacy/P1': { examSystem: 'alevel', subject: 'english-language', tags: CAIE_ALEVEL_ENG_ALL },
  'cie/english-language-legacy/P2': { examSystem: 'alevel', subject: 'english-language', tags: CAIE_ALEVEL_ENG_ALL },
  'cie/igcse-economics/P1': { examSystem: 'igcse', subject: 'economics', tags: CAIE_IGCSE_ECON_ALL },
  'cie/igcse-economics/P2': { examSystem: 'igcse', subject: 'economics', tags: CAIE_IGCSE_ECON_ALL },
  'cie/igcse-english-first-language/P1': { examSystem: 'igcse', subject: 'english-first-language', tags: CAIE_IGCSE_EFL_ALL },
  'cie/igcse-english-first-language/P2': { examSystem: 'igcse', subject: 'english-first-language', tags: CAIE_IGCSE_EFL_ALL },
  /* 0500 的组件号 31/32/33（只有 s19 有）落在卷组 P3（十位=卷号、个位=变体号）
   * ⇒ 不登记 P3 的话，这 3 份卷在索引里点得开、但组不出卷。 */
  'cie/igcse-english-first-language/P3': { examSystem: 'igcse', subject: 'english-first-language', tags: CAIE_IGCSE_EFL_ALL },
  'cie/igcse-geography/P1': { examSystem: 'igcse', subject: 'geography', tags: CAIE_IGCSE_GEO_ALL },
  'cie/igcse-geography/P2': { examSystem: 'igcse', subject: 'geography', tags: CAIE_IGCSE_GEO_ALL },
  'cie/igcse-history/P1': { examSystem: 'igcse', subject: 'history', tags: CAIE_IGCSE_HIST_ALL },
  'cie/igcse-history/P2': { examSystem: 'igcse', subject: 'history', tags: CAIE_IGCSE_HIST_ALL },
  'cie/igcse-computer-science/P1': { examSystem: 'igcse', subject: 'computer-science', tags: CAIE_IGCSE_CS_ALL },
  'cie/igcse-computer-science/P2': { examSystem: 'igcse', subject: 'computer-science', tags: CAIE_IGCSE_CS_ALL },
  'cie/igcse-business-studies/P1': { examSystem: 'igcse', subject: 'business-studies', tags: CAIE_IGCSE_BUS_ALL },
  'cie/igcse-business-studies/P2': { examSystem: 'igcse', subject: 'business-studies', tags: CAIE_IGCSE_BUS_ALL },

  /* ── IB：数学 AA HL ──
     ⚠️ 题库里 IB 的题很少（math-aa 现仅 1 道），组卷会因题量不足而截断 ——
     这是如实暴露，不是 bug；卷面本身（考纲范围）是对的。 */
  'ib/math-aa-hl/P1': { examSystem: 'ib', subject: 'mathematics-aa', tags: IB_AA_ALL },
  'ib/math-aa-hl/P2': { examSystem: 'ib', subject: 'mathematics-aa', tags: IB_AA_ALL },
  'ib/math-aa-hl/P3': { examSystem: 'ib', subject: 'mathematics-aa', tags: IB_AA_P3 },

  /* ── IB：物理 HL ── */
  'ib/physics-hl/P1': { examSystem: 'ib', subject: 'physics', tags: IB_PHYS_ALL },
  'ib/physics-hl/P2': { examSystem: 'ib', subject: 'physics', tags: IB_PHYS_ALL },
  'ib/physics-hl/P3': { examSystem: 'ib', subject: 'physics', tags: IB_PHYS_ALL },
  /* 2025 起新大纲把 Paper 1 拆成 1A（MC）/ 1B（数据与实验），单元单列，映射仍覆盖全考纲 */
  'ib/physics-hl/P1A': { examSystem: 'ib', subject: 'physics', tags: IB_PHYS_ALL },
  'ib/physics-hl/P1B': { examSystem: 'ib', subject: 'physics', tags: IB_PHYS_ALL }
};

/**
 * 高考：按**科目**组卷（不是按卷名）。
 * 高考的「单元」是卷别（全国一卷 / 北京卷 / 上海卷…），卷别差异在考点层面很小，
 * 按科目组卷更贴近实际备考；卷别仍然在真题库里可查。
 */
export const GAOKAO_SUBJECT_BINDINGS: Record<string, PaperExamBinding> = {
  数学: {
    examSystem: 'gaokao',
    subject: '数学',
    tags: [
      '集合与常用逻辑',
      '函数与导数',
      '三角函数',
      '解三角形',
      '平面向量',
      '数列',
      '不等式',
      '复数',
      '立体几何',
      '解析几何',
      '概率与统计',
      '计数原理'
    ]
  },
  物理: {
    examSystem: 'gaokao',
    subject: '物理',
    tags: [
      '运动学',
      '牛顿运动定律',
      '功和能',
      '动量',
      '电场与电势',
      '恒定电流',
      '磁场与电磁感应',
      '机械振动与波',
      '光学',
      '热学'
    ]
  },
  化学: {
    examSystem: 'gaokao',
    subject: '化学',
    tags: [
      '物质结构与元素周期律',
      '化学平衡',
      '水溶液中的离子平衡',
      '氧化还原与电化学',
      '有机化学基础',
      '化学实验',
      '化学反应速率',
      '化学计量'
    ]
  },
  生物: {
    examSystem: 'gaokao',
    subject: '生物',
    tags: ['细胞结构与功能', '细胞代谢', '遗传与变异', '稳态与调节', '生态与环境', '生物技术实践']
  },
  英语: {
    examSystem: 'gaokao',
    subject: '英语',
    tags: [
      '时态与语态',
      '非谓语动词',
      '定语从句',
      '名词性从句',
      '状语从句',
      '虚拟语气',
      '词义辨析',
      '阅读理解'
    ]
  },
  语文: {
    examSystem: 'gaokao',
    subject: '语文',
    tags: ['语言文字运用', '古代诗文阅读', '现代文阅读', '写作', '文学常识', '文言文实词虚词']
  },
  历史: {
    examSystem: 'gaokao',
    subject: '历史',
    tags: ['中国古代史', '中国近现代史', '世界古代史', '世界近现代史', '史料实证', '历史解释']
  },
  /* 2026-12-03 审计修：键必须是 papers.json 里的 subjectId（「政治」），
     而 value 里的 subject 是**题库学科名**（「思想政治」）—— 这两个词本来就不一样。
     改前键写成「思想政治」，papers 传「政治」时 GAOKAO_SUBJECT_BINDINGS['政治'] 是 undefined
     ⇒ 高考政治整套真题一条也组不了卷（库里明明有 10 个卷单元）。 */
  政治: {
    examSystem: 'gaokao',
    subject: '思想政治',
    tags: ['中国特色社会主义', '经济与社会', '政治与法治', '哲学与文化', '唯物辩证法', '认识论']
  },
  地理: {
    examSystem: 'gaokao',
    subject: '地理',
    tags: ['自然地理', '人文地理', '区域地理', '地图与等值线', '大气与气候', '水循环与洋流']
  }
};

/** 查一个真题单元的组卷坐标；查不到返回 null（= 这套卷组不了） */
export function bindingForUnit(
  boardId: string,
  subjectId: string,
  unitBase: string
): PaperExamBinding | null {
  const direct = PAPER_EXAM_BINDINGS[unitKey(boardId, subjectId, unitBase)];
  if (direct) return direct;
  if (boardId === 'gaokao') {
    const bySubject = GAOKAO_SUBJECT_BINDINGS[subjectId];
    if (bySubject) return bySubject;
  }
  return null;
}

/** 查一个考试局 + 科目的组卷坐标（高考走科目级；其余走单元级） */
export function bindingForSubject(boardId: string, subjectId: string): PaperExamBinding | null {
  if (boardId === 'gaokao') {
    const bySubject = GAOKAO_SUBJECT_BINDINGS[subjectId];
    if (bySubject) return bySubject;
  }
  return null;
}
