import type {
  ZoteroAgentToolInfo,
  ZoteroBibMergeMode,
  ZoteroBibMergeResponse,
  ZoteroBrowseResult,
  ZoteroCollection,
  ZoteroConnectorSettingsPatch,
  ZoteroItemDetail,
  ZoteroItemRef,
  ZoteroItemSummary,
  ZoteroLibrary,
  ZoteroProjectConfig,
  ZoteroProjectConfigPatch,
  ZoteroProjectScope,
  ZoteroSearchRequest,
  ZoteroSearchResult,
  ZoteroStatus,
  ZoteroTag,
} from "@/lib/zotero-api";

export const DEMO_ZOTERO_STORAGE_KEY = "catalex-demo-zotero-state";
const DEMO_PROJECT_ROOT = "/browser-demo/My first project";
const DEFAULT_DEMO_LOCAL_PORT = 23119;
const DEMO_WEB_ENDPOINT = "https://api.zotero.org";

export const DEMO_ZOTERO_SCENARIOS = {
  "local-bbt": "Zotero: Local + BBT",
  "local-only": "Zotero: Local only (no BBT)",
  "local-api-disabled": "Zotero: Local API disabled",
  closed: "Zotero: Closed",
};

export type DemoZoteroScenario = keyof typeof DEMO_ZOTERO_SCENARIOS;

const DEMO_ZOTERO_TOOLS: ZoteroAgentToolInfo[] = [
  {
    name: "zotero_browse",
    description: "Scope, collections, tags, optional targetBibPath.",
  },
  {
    name: "zotero_search",
    description: "Search project scope or all Zotero.",
  },
  {
    name: "zotero_get_item",
    description: "Get 1-10 items with BibTeX, abstracts, notes and highlights.",
  },
];

interface DemoZoteroGlobalState {
  scenario: DemoZoteroScenario;
  extensionEnabled: boolean;
  localEnabled: boolean;
  bbtEnabled: boolean;
  webEnabled: boolean;
  localPort: number;
  webApiKey: string | null;
  webUsername: string | null;
  webUserId: string | null;
  mcpEnabled: boolean;
  enabledTools: string[];
}

interface DemoZoteroState extends DemoZoteroGlobalState {
  libraries: ZoteroLibrary[];
  collections: ZoteroCollection[];
  items: ZoteroItemDetail[];
  projectConfigs: Map<string, ZoteroProjectConfig>;
  addedPaperCounter: number;
}

const INITIAL_LIBRARIES: ZoteroLibrary[] = [
  { id: "user", kind: "user", name: "My Library", groupId: null },
  { id: "group:42", kind: "group", name: "NLP Lab Group", groupId: 42 },
];

const INITIAL_COLLECTIONS: ZoteroCollection[] = [
  {
    key: "EVAL_BENCH",
    libraryId: "user",
    name: "Evaluation Benchmarks",
    parentKey: null,
    itemCount: 0,
  },
  {
    key: "READING_LIST",
    libraryId: "user",
    name: "Reading List",
    parentKey: null,
    itemCount: 0,
  },
  {
    key: "TRANSFORMERS",
    libraryId: "user",
    name: "Transformers",
    parentKey: "READING_LIST",
    itemCount: 0,
  },
  {
    key: "LONG_CONTEXT",
    libraryId: "user",
    name: "Long Context",
    parentKey: "TRANSFORMERS",
    itemCount: 0,
  },
  {
    key: "SHARED_BASELINES",
    libraryId: "group:42",
    name: "Shared Baselines",
    parentKey: null,
    itemCount: 0,
  },
];

const INITIAL_ITEMS: ZoteroItemDetail[] = [
  {
    key: "VASWANI17",
    libraryId: "user",
    itemType: "conferencePaper",
    citekey: "vaswani2017attention",
    title: "Attention Is All You Need",
    authors: [
      "Ashish Vaswani",
      "Noam Shazeer",
      "Niki Parmar",
      "Jakob Uszkoreit",
      "Llion Jones",
      "Aidan N. Gomez",
      "Łukasz Kaiser",
      "Illia Polosukhin",
    ],
    year: "2017",
    venue: "NeurIPS",
    doi: "10.48550/arXiv.1706.03762",
    url: "https://arxiv.org/abs/1706.03762",
    tags: ["transformers", "attention", "foundational"],
    collections: ["TRANSFORMERS"],
    numChildren: 3,
    hasNotes: true,
    hasHighlights: true,
    hasPdf: true,
    pdfAttachmentKey: "PDF_VASWANI17",
    abstractText:
      "The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely.",
    notes: [
      "Core citation for multi-head self-attention and sinusoidal positional encodings.",
    ],
    annotations: [
      {
        annotationKey: "ANN_VASWANI_1",
        attachmentKey: "PDF_VASWANI17",
        text: "We propose a new simple network architecture, the Transformer, based solely on attention mechanisms.",
        comment: "Cite in Section 1 introduction",
        pageLabel: "1",
        color: "#ffd400",
      },
      {
        annotationKey: "ANN_VASWANI_2",
        attachmentKey: "PDF_VASWANI17",
        text: "Multi-head attention allows the model to jointly attend to information from different representation subspaces at different positions.",
        comment: "Contrast with linear-complexity attention baselines",
        pageLabel: "5",
        color: "#5fb236",
      },
    ],
    attachments: [
      {
        key: "PDF_VASWANI17",
        title: "Attention Is All You Need.pdf",
        contentType: "application/pdf",
        filename: "vaswani2017attention.pdf",
      },
    ],
    bibtex: `@inproceedings{vaswani2017attention,
  title = {Attention Is All You Need},
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, {\\L}ukasz and Polosukhin, Illia},
  booktitle = {Advances in Neural Information Processing Systems (NeurIPS)},
  year = {2017},
  doi = {10.48550/arXiv.1706.03762}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
  {
    key: "DAO22FLASH",
    libraryId: "user",
    itemType: "conferencePaper",
    citekey: "dao2022flashattention",
    title:
      "FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness",
    authors: [
      "Tri Dao",
      "Daniel Y. Fu",
      "Stefano Ermon",
      "Atri Rudra",
      "Christopher Ré",
    ],
    year: "2022",
    venue: "NeurIPS",
    doi: "10.48550/arXiv.2205.14135",
    url: "https://arxiv.org/abs/2205.14135",
    tags: ["transformers", "efficiency", "long-context"],
    collections: ["TRANSFORMERS", "LONG_CONTEXT"],
    numChildren: 2,
    hasNotes: true,
    hasHighlights: true,
    hasPdf: true,
    pdfAttachmentKey: "PDF_DAO22",
    abstractText:
      "Transformers are slow and memory-hungry on long sequences, since the time and memory complexity of self-attention are quadratic in sequence length. We argue that a missing principle is making attention algorithms IO-aware—accounting for reads and writes between levels of GPU memory.",
    notes: [
      "Tiling in SRAM avoids materializing the N×N attention matrix in HBM.",
    ],
    annotations: [
      {
        annotationKey: "ANN_DAO_1",
        attachmentKey: "PDF_DAO22",
        text: "FlashAttention uses tiling to reduce the number of memory reads/writes between GPU high bandwidth memory (HBM) and GPU on-chip SRAM.",
        comment: "Useful for Section 2 efficiency discussion",
        pageLabel: "2",
        color: "#2ea8e5",
      },
    ],
    attachments: [
      {
        key: "PDF_DAO22",
        title: "FlashAttention.pdf",
        contentType: "application/pdf",
        filename: "dao2022flashattention.pdf",
      },
    ],
    bibtex: `@inproceedings{dao2022flashattention,
  title = {{FlashAttention}: Fast and Memory-Efficient Exact Attention with {IO}-Awareness},
  author = {Dao, Tri and Fu, Daniel Y. and Ermon, Stefano and Rudra, Atri and R{\\'e}, Christopher},
  booktitle = {Advances in Neural Information Processing Systems (NeurIPS)},
  year = {2022},
  doi = {10.48550/arXiv.2205.14135}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
  {
    key: "LIU24LOST",
    libraryId: "user",
    itemType: "journalArticle",
    citekey: "liu2024lost",
    title: "Lost in the Middle: How Language Models Use Long Contexts",
    authors: [
      "Nelson F. Liu",
      "Kevin Lin",
      "John Hewitt",
      "Ashwin Paranjape",
      "Michele Bevilacqua",
      "Fabio Petroni",
      "Percy Liang",
    ],
    year: "2024",
    venue: "TACL",
    doi: "10.1162/tacl_a_00638",
    url: "https://aclanthology.org/2024.tacl-1.9/",
    tags: ["long-context", "evaluation", "retrieval"],
    collections: ["LONG_CONTEXT", "EVAL_BENCH"],
    numChildren: 2,
    hasNotes: true,
    hasHighlights: true,
    hasPdf: true,
    pdfAttachmentKey: "PDF_LIU24",
    abstractText:
      "While recent language models have the ability to take long contexts as input, relatively little is known about how well they use longer context. We analyze the performance of language models on two tasks that require identifying relevant information in their input contexts: multi-document question answering and key-value retrieval.",
    notes: [
      "U-shaped performance curve: accuracy drops sharply when evidence sits in the middle of the context window.",
    ],
    annotations: [
      {
        annotationKey: "ANN_LIU_1",
        attachmentKey: "PDF_LIU24",
        text: "Performance is often highest when relevant information occurs at the beginning or end of the input context, and significantly degrades when models must access relevant information in the middle of long contexts.",
        comment: "Motivate our context-ordering ablation",
        pageLabel: "1",
        color: "#ffd400",
      },
    ],
    attachments: [
      {
        key: "PDF_LIU24",
        title: "Lost in the Middle.pdf",
        contentType: "application/pdf",
        filename: "liu2024lost.pdf",
      },
    ],
    bibtex: `@article{liu2024lost,
  title = {Lost in the Middle: How Language Models Use Long Contexts},
  author = {Liu, Nelson F. and Lin, Kevin and Hewitt, John and Paranjape, Ashwin and Bevilacqua, Michele and Petroni, Fabio and Liang, Percy},
  journal = {Transactions of the Association for Computational Linguistics (TACL)},
  volume = {12},
  pages = {157--173},
  year = {2024},
  doi = {10.1162/tacl_a_00638}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
  {
    key: "PRESS22ALIBI",
    libraryId: "user",
    itemType: "conferencePaper",
    citekey: "press2022alibi",
    title:
      "Train Short, Test Long: Attention with Linear Biases Enables Input Length Extrapolation",
    authors: ["Ofir Press", "Noah A. Smith", "Mike Lewis"],
    year: "2022",
    venue: "ICLR",
    doi: "10.48550/arXiv.2108.12409",
    url: "https://arxiv.org/abs/2108.12409",
    tags: ["long-context", "positional-encoding", "transformers"],
    collections: ["LONG_CONTEXT"],
    numChildren: 1,
    hasNotes: true,
    hasHighlights: false,
    hasPdf: true,
    pdfAttachmentKey: "PDF_PRESS22",
    abstractText:
      "Since the introduction of the transformer model by Vaswani et al. (2017), a fundamental question has yet to be answered: how does a model achieve extrapolation at inference time for sequences that are longer than it saw during training? We introduce Attention with Linear Biases (ALiBi), which biases query-key attention scores with a penalty proportional to their distance.",
    notes: [
      "Simple static slope penalty per head enables zero-shot length extrapolation.",
    ],
    annotations: [],
    attachments: [],
    bibtex: `@inproceedings{press2022alibi,
  title = {Train Short, Test Long: Attention with Linear Biases Enables Input Length Extrapolation},
  author = {Press, Ofir and Smith, Noah A. and Lewis, Mike},
  booktitle = {International Conference on Learning Representations (ICLR)},
  year = {2022},
  doi = {10.48550/arXiv.2108.12409}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
  {
    key: "SU24ROFORMER",
    libraryId: "user",
    itemType: "journalArticle",
    citekey: "su2024roformer",
    title: "RoFormer: Enhanced Transformer with Rotary Position Embedding",
    authors: [
      "Jianlin Su",
      "Murtadha Ahmed",
      "Yu Lu",
      "Shengfeng Pan",
      "Wen Bo",
      "Yunfeng Liu",
    ],
    year: "2024",
    venue: "Neurocomputing",
    doi: "10.1016/j.neucom.2023.127063",
    url: "https://arxiv.org/abs/2104.09864",
    tags: ["positional-encoding", "transformers"],
    collections: ["TRANSFORMERS"],
    numChildren: 1,
    hasNotes: false,
    hasHighlights: true,
    hasPdf: true,
    pdfAttachmentKey: "PDF_SU24",
    abstractText:
      "Position encoding recently has shown effective in the transformer architecture. It enables valuable supervision for dependency modeling between elements at different positions of the sequence. In this work, we propose Rotary Position Embedding (RoPE) to encode absolute position with a rotation matrix while incorporating explicit relative position dependency in self-attention.",
    notes: [],
    annotations: [
      {
        annotationKey: "ANN_SU_1",
        attachmentKey: "PDF_SU24",
        text: "RoPE encodes the absolute position with a rotation matrix and meanwhile incorporates the explicit relative position dependency in self-attention formulation.",
        comment: "Compare RoPE vs ALiBi in Table 1",
        pageLabel: "3",
        color: "#ff6666",
      },
    ],
    attachments: [],
    bibtex: `@article{su2024roformer,
  title = {{RoFormer}: Enhanced Transformer with Rotary Position Embedding},
  author = {Su, Jianlin and Ahmed, Murtadha and Lu, Yu and Pan, Shengfeng and Bo, Wen and Liu, Yunfeng},
  journal = {Neurocomputing},
  volume = {568},
  pages = {127063},
  year = {2024},
  doi = {10.1016/j.neucom.2023.127063}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
  {
    key: "ZHENG23JUDGE",
    libraryId: "user",
    itemType: "conferencePaper",
    citekey: "zheng2023judging",
    title: "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena",
    authors: [
      "Lianmin Zheng",
      "Wei-Lin Chiang",
      "Ying Sheng",
      "Siyuan Zhuang",
      "Zhanghao Wu",
      "Yonghao Zhuang",
      "Ion Stoica",
    ],
    year: "2023",
    venue: "NeurIPS Datasets & Benchmarks",
    doi: "10.48550/arXiv.2306.05685",
    url: "https://arxiv.org/abs/2306.05685",
    tags: ["evaluation", "benchmarks"],
    collections: ["EVAL_BENCH"],
    numChildren: 1,
    hasNotes: true,
    hasHighlights: false,
    hasPdf: true,
    pdfAttachmentKey: "PDF_ZHENG23",
    abstractText:
      "Evaluating large language model (LLM) based chat assistants is challenging due to their broad capabilities and the inadequacy of existing benchmarks in measuring human preferences. We systematically examine LLM-as-a-judge biases including position, verbosity, and self-enhancement bias.",
    notes: ["Remember to counterbalance layout order to avoid position bias."],
    annotations: [],
    attachments: [],
    bibtex: `@inproceedings{zheng2023judging,
  title = {Judging {LLM}-as-a-Judge with {MT}-Bench and Chatbot Arena},
  author = {Zheng, Lianmin and Chiang, Wei-Lin and Sheng, Ying and Zhuang, Siyuan and Wu, Zhanghao and Zhuang, Yonghao and Stoica, Ion},
  booktitle = {Advances in Neural Information Processing Systems (NeurIPS)},
  year = {2023},
  doi = {10.48550/arXiv.2306.05685}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
  {
    key: "LEWIS20RAG",
    libraryId: "group:42",
    itemType: "conferencePaper",
    citekey: "lewis2020rag",
    title: "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks",
    authors: [
      "Patrick Lewis",
      "Ethan Perez",
      "Aleksandra Piktus",
      "Fabio Petroni",
      "Vladimir Karpukhin",
      "Douwe Kiela",
    ],
    year: "2020",
    venue: "NeurIPS",
    doi: "10.48550/arXiv.2005.11401",
    url: "https://arxiv.org/abs/2005.11401",
    tags: ["retrieval", "foundational"],
    collections: ["SHARED_BASELINES"],
    numChildren: 2,
    hasNotes: true,
    hasHighlights: false,
    hasPdf: true,
    pdfAttachmentKey: "PDF_LEWIS20",
    abstractText:
      "Large pre-trained language models have been shown to store factual knowledge in their parameters, and achieve state-of-the-art results when fine-tuned on downstream NLP tasks. We explore a general-purpose fine-tuning recipe for retrieval-augmented generation (RAG) combining parametric and non-parametric memory.",
    notes: ["Lab shared baseline for grounded citation generation."],
    annotations: [],
    attachments: [],
    bibtex: `@inproceedings{lewis2020rag,
  title = {Retrieval-Augmented Generation for Knowledge-Intensive {NLP} Tasks},
  author = {Lewis, Patrick and Perez, Ethan and Piktus, Aleksandra and Petroni, Fabio and Karpukhin, Vladimir and Kiela, Douwe},
  booktitle = {Advances in Neural Information Processing Systems (NeurIPS)},
  year = {2020},
  doi = {10.48550/arXiv.2005.11401}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
];

const EXTRA_DEMO_PAPERS: Omit<ZoteroItemDetail, "key">[] = [
  {
    libraryId: "user",
    itemType: "conferencePaper",
    citekey: "chen2026kvpress",
    title:
      "Adaptive KV-Cache Compression for Interactive Long-Context Writing Assistants",
    authors: ["Maya Chen", "David Patel", "Elena Rossi"],
    year: "2026",
    venue: "ACL",
    doi: "10.48550/arXiv.2601.04112",
    url: "https://arxiv.org/abs/2601.04112",
    tags: ["long-context", "efficiency", "writing"],
    collections: ["DRAFTS_2026"],
    numChildren: 2,
    hasNotes: true,
    hasHighlights: true,
    hasPdf: true,
    pdfAttachmentKey: "PDF_CHEN26",
    abstractText:
      "Interactive academic writing assistants repeatedly revisit earlier sections and bibliography files across multi-turn editing sessions. We introduce an adaptive KV-cache eviction policy guided by document outline boundaries that reduces latency by 3.4x without degrading citation accuracy.",
    notes: [
      "Freshly added in Zotero Desktop — verify it appears after clicking Refresh!",
    ],
    annotations: [
      {
        annotationKey: "ANN_CHEN26_1",
        attachmentKey: "PDF_CHEN26",
        text: "Section-aware cache retention preserves cross-section citation consistency at 25% of the memory footprint.",
        comment: "Great related work point for Section 3",
        pageLabel: "4",
        color: "#ffd400",
      },
    ],
    attachments: [],
    bibtex: `@inproceedings{chen2026kvpress,
  title = {Adaptive {KV}-Cache Compression for Interactive Long-Context Writing Assistants},
  author = {Chen, Maya and Patel, David and Rossi, Elena},
  booktitle = {Proceedings of the Association for Computational Linguistics (ACL)},
  year = {2026},
  doi = {10.48550/arXiv.2601.04112}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
  {
    libraryId: "user",
    itemType: "journalArticle",
    citekey: "okonkwo2026citation",
    title: "Structured Citation Grounding for Scholarly LaTeX Co-Authoring",
    authors: ["Chidi Okonkwo", "Hannah Kim"],
    year: "2026",
    venue: "CHI",
    doi: "10.1145/3613904.3642910",
    url: null,
    tags: ["writing", "evaluation", "retrieval"],
    collections: ["DRAFTS_2026"],
    numChildren: 1,
    hasNotes: true,
    hasHighlights: false,
    hasPdf: true,
    pdfAttachmentKey: "PDF_OKONKWO26",
    abstractText:
      "Authors collaborating with AI writing tools frequently struggle to verify inline citations against their personal reference libraries. We present a scoped bibliography workflow that keeps human writers and assistants synchronized on the same reference subset.",
    notes: ["Matches Catalex single-scope Zotero workflow."],
    annotations: [],
    attachments: [],
    bibtex: `@article{okonkwo2026citation,
  title = {Structured Citation Grounding for Scholarly {LaTeX} Co-Authoring},
  author = {Okonkwo, Chidi and Kim, Hannah},
  journal = {Proceedings of the CHI Conference on Human Factors in Computing Systems},
  year = {2026},
  doi = {10.1145/3613904.3642910}
}`,
    fulltext: null,
    fulltextTruncated: false,
  },
];

function isZoteroDemoUrl(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("zotero");
}

function createInitialState(): DemoZoteroState {
  const state: DemoZoteroState = {
    scenario: "local-bbt",
    extensionEnabled: true,
    localEnabled: true,
    bbtEnabled: true,
    webEnabled: true,
    localPort: DEFAULT_DEMO_LOCAL_PORT,
    webApiKey: null,
    webUsername: null,
    webUserId: null,
    mcpEnabled: true,
    enabledTools: DEMO_ZOTERO_TOOLS.map((tool) => tool.name),
    libraries: structuredClone(INITIAL_LIBRARIES),
    collections: structuredClone(INITIAL_COLLECTIONS),
    items: structuredClone(INITIAL_ITEMS),
    projectConfigs: new Map(),
    addedPaperCounter: 0,
  };
  hydrateGlobalStateFromStorage(state);
  return state;
}

function hydrateGlobalStateFromStorage(state: DemoZoteroState) {
  if (!isZoteroDemoUrl() || typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(DEMO_ZOTERO_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<DemoZoteroGlobalState>;
    if (
      parsed.scenario &&
      Object.keys(DEMO_ZOTERO_SCENARIOS).includes(parsed.scenario)
    ) {
      state.scenario = parsed.scenario;
    }
    state.extensionEnabled = parsed.extensionEnabled !== false;
    if (typeof parsed.localEnabled === "boolean") {
      state.localEnabled = parsed.localEnabled;
    }
    if (typeof parsed.bbtEnabled === "boolean") {
      state.bbtEnabled = parsed.bbtEnabled;
    }
    if (typeof parsed.webEnabled === "boolean") {
      state.webEnabled = parsed.webEnabled;
    }
    if (
      typeof parsed.localPort === "number" &&
      Number.isInteger(parsed.localPort) &&
      parsed.localPort >= 1 &&
      parsed.localPort <= 65535
    ) {
      state.localPort = parsed.localPort;
    }
    if ("webApiKey" in parsed) {
      state.webApiKey = parsed.webApiKey ?? null;
    }
    if ("webUsername" in parsed) {
      state.webUsername = parsed.webUsername ?? null;
    }
    if ("webUserId" in parsed) {
      state.webUserId = parsed.webUserId ?? null;
    }
    if (typeof parsed.mcpEnabled === "boolean") {
      state.mcpEnabled = parsed.mcpEnabled;
    }
    if (Array.isArray(parsed.enabledTools)) {
      const allowed = new Set(DEMO_ZOTERO_TOOLS.map((tool) => tool.name));
      state.enabledTools = parsed.enabledTools.filter(
        (name): name is string => typeof name === "string" && allowed.has(name),
      );
    }
  } catch {
    // Ignore malformed demo state.
  }
}

function persistGlobalStateToStorage(state: DemoZoteroState) {
  if (!isZoteroDemoUrl() || typeof localStorage === "undefined") return;
  try {
    const payload: DemoZoteroGlobalState = {
      scenario: state.scenario,
      extensionEnabled: state.extensionEnabled,
      localEnabled: state.localEnabled,
      bbtEnabled: state.bbtEnabled,
      webEnabled: state.webEnabled,
      localPort: state.localPort,
      webApiKey: state.webApiKey,
      webUsername: state.webUsername,
      webUserId: state.webUserId,
      mcpEnabled: state.mcpEnabled,
      enabledTools: state.enabledTools,
    };
    localStorage.setItem(DEMO_ZOTERO_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors in private browsing.
  }
}

let demoState: DemoZoteroState = createInitialState();

export function resetDemoZoteroState() {
  demoState = createInitialState();
}

export function getDemoZoteroScenario(): DemoZoteroScenario {
  hydrateGlobalStateFromStorage(demoState);
  return demoState.scenario;
}

export function setDemoZoteroScenario(scenario: DemoZoteroScenario): void {
  hydrateGlobalStateFromStorage(demoState);
  demoState.scenario = scenario;
  persistGlobalStateToStorage(demoState);
}

export function getDemoZoteroConnected(): boolean {
  const scenario = getDemoZoteroScenario();
  return scenario === "local-bbt" || scenario === "local-only";
}

export function setDemoZoteroConnected(connected: boolean) {
  setDemoZoteroScenario(connected ? "local-bbt" : "closed");
}

export function addDemoZoteroPaperAndCollection(): {
  title: string;
  collectionName: string;
} {
  const collectionName = "2026 Drafts";
  if (!demoState.collections.some((c) => c.key === "DRAFTS_2026")) {
    demoState.collections.push({
      key: "DRAFTS_2026",
      libraryId: "user",
      name: collectionName,
      parentKey: null,
      itemCount: 0,
    });
  }

  const idx = demoState.addedPaperCounter++;
  const template = EXTRA_DEMO_PAPERS[idx % EXTRA_DEMO_PAPERS.length];
  const suffix = idx >= EXTRA_DEMO_PAPERS.length ? `_${idx + 1}` : "";
  const citekey = `${template.citekey}${suffix}`;
  const title = suffix ? `${template.title} (Part ${idx + 1})` : template.title;
  const bibtex = suffix
    ? template.bibtex.replace(template.citekey, citekey)
    : template.bibtex;

  const newItem: ZoteroItemDetail = {
    ...structuredClone(template),
    key: `DEMO_ADDED_${idx + 1}`,
    citekey,
    title,
    bibtex,
  };
  demoState.items.unshift(newItem);
  return { title, collectionName };
}

function buildStatus(localOnly = false): ZoteroStatus {
  const scenario = getDemoZoteroScenario();
  const localPort =
    Number.isInteger(demoState.localPort) &&
    demoState.localPort >= 1 &&
    demoState.localPort <= 65535
      ? demoState.localPort
      : DEFAULT_DEMO_LOCAL_PORT;
  const localAvailable =
    demoState.extensionEnabled &&
    demoState.localEnabled &&
    (scenario === "local-bbt" || scenario === "local-only");
  const bbtAvailable =
    localAvailable && demoState.bbtEnabled && scenario === "local-bbt";
  const webConfigured = Boolean(demoState.webApiKey);
  const canUseWeb =
    demoState.extensionEnabled &&
    !localOnly &&
    demoState.webEnabled &&
    webConfigured;
  const activeTransport = localAvailable ? "local" : canUseWeb ? "web" : "none";
  const connected = activeTransport !== "none";

  return {
    extensionEnabled: demoState.extensionEnabled,
    connected,
    activeTransport,
    localAvailable,
    localStatus: localAvailable
      ? "available"
      : demoState.extensionEnabled && scenario === "local-api-disabled"
        ? "local_api_disabled"
        : "not_running",
    bbtAvailable,
    webConfigured,
    webUsername: demoState.webUsername,
    webUserId: demoState.webUserId,
    localEnabled: demoState.localEnabled,
    bbtEnabled: demoState.bbtEnabled,
    webEnabled: demoState.webEnabled,
    localPort,
    localEndpoint: `http://127.0.0.1:${localPort}/api`,
    bbtEndpoint: `http://127.0.0.1:${localPort}/better-bibtex/json-rpc`,
    webEndpoint: DEMO_WEB_ENDPOINT,
    mcpEnabled: demoState.mcpEnabled,
    availableTools: DEMO_ZOTERO_TOOLS,
    enabledTools: [...demoState.enabledTools],
  };
}

function requireConnectedStatus(localOnly: boolean): ZoteroStatus {
  const status = buildStatus(localOnly);
  if (!status.extensionEnabled) {
    throw new Error("Zotero extension is disabled in Settings.");
  }
  if (!status.connected) {
    throw new Error(
      "Zotero is not connected. Open Zotero Desktop or configure a Web API key.",
    );
  }
  return status;
}

function getOrCreateProjectConfig(projectRoot: string): ZoteroProjectConfig {
  const existing = demoState.projectConfigs.get(projectRoot);
  if (existing) return structuredClone(existing);

  const defaultEnabled = isZoteroDemoUrl() && projectRoot === DEMO_PROJECT_ROOT;
  const created: ZoteroProjectConfig = {
    enabled: defaultEnabled,
    scope: { mode: "all", libraries: [], collections: [], tags: [] },
    targetBibPath: null,
    duplicateBehavior: "skip",
    lastSyncedAt: null,
    itemKeyMap: {},
  };
  demoState.projectConfigs.set(projectRoot, created);
  return structuredClone(created);
}

function expandCollectionDescendants(
  libraryId: string,
  rootKey: string,
  collections: readonly ZoteroCollection[],
): Set<string> {
  const result = new Set<string>([rootKey]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const col of collections) {
      if (
        col.libraryId === libraryId &&
        col.parentKey &&
        result.has(col.parentKey) &&
        !result.has(col.key)
      ) {
        result.add(col.key);
        changed = true;
      }
    }
  }
  return result;
}

function filterItemsByScope(
  items: readonly ZoteroItemDetail[],
  scope: ZoteroProjectScope | null,
  scopeMode: "project" | "all",
  req?: {
    libraryId?: string;
    collectionKey?: string;
    tags?: string[];
  },
): ZoteroItemDetail[] {
  let pool = [...items];

  if (scopeMode === "project" && scope && scope.mode === "custom") {
    const scopeTags = scope.tags
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const hasLibraries = scope.libraries.length > 0;
    const hasCollections = scope.collections.length > 0;

    if (!hasLibraries && !hasCollections && scopeTags.length === 0) {
      return [];
    }

    if (hasLibraries || hasCollections) {
      const allowedLibs = new Set(scope.libraries);
      const allowedColsByLib = new Map<string, Set<string>>();
      for (const sc of scope.collections) {
        const expanded = expandCollectionDescendants(
          sc.libraryId,
          sc.key,
          demoState.collections,
        );
        const existing = allowedColsByLib.get(sc.libraryId) ?? new Set();
        for (const k of expanded) existing.add(k);
        allowedColsByLib.set(sc.libraryId, existing);
      }

      pool = pool.filter((item) => {
        if (allowedLibs.has(item.libraryId)) return true;
        const libCols = allowedColsByLib.get(item.libraryId);
        if (!libCols) return false;
        return item.collections.some((key) => libCols.has(key));
      });
    }

    if (scopeTags.length > 0) {
      pool = pool.filter((item) => {
        const lowerTags = new Set(item.tags.map((t) => t.toLowerCase()));
        return scopeTags.some((t) => lowerTags.has(t));
      });
    }
  }

  if (req?.collectionKey) {
    const libId = req.libraryId ?? "user";
    const expanded = expandCollectionDescendants(
      libId,
      req.collectionKey,
      demoState.collections,
    );
    pool = pool.filter(
      (item) =>
        item.libraryId === libId &&
        item.collections.some((k) => expanded.has(k)),
    );
  } else if (req?.libraryId) {
    pool = pool.filter((item) => item.libraryId === req.libraryId);
  }

  if (req?.tags && req.tags.length > 0) {
    const reqTags = req.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
    pool = pool.filter((item) => {
      const lowerTags = new Set(item.tags.map((t) => t.toLowerCase()));
      return reqTags.every((t) => lowerTags.has(t));
    });
  }

  return pool;
}

function toSummary(detail: ZoteroItemDetail): ZoteroItemSummary {
  const {
    abstractText: _abstractText,
    notes: _notes,
    annotations: _annotations,
    attachments: _attachments,
    bibtex: _bibtex,
    fulltext: _fulltext,
    fulltextTruncated: _fulltextTruncated,
    ...summary
  } = detail;
  return structuredClone(summary);
}

/** Clean brace-balanced BibTeX merger preserving user comments and manual entries. */
function mergeBibtexEntries(
  existingContent: string,
  items: readonly ZoteroItemDetail[],
  config: ZoteroProjectConfig,
): ZoteroBibMergeResponse {
  const skip = (config.duplicateBehavior ?? "skip") === "skip";
  const byCitekey = new Map(
    findBibtexEntryRanges(existingContent).map((entry) => [
      entry.citekey.toLowerCase(),
      entry,
    ]),
  );

  const replacements: Array<{ start: number; end: number; text: string }> = [];
  const additions: string[] = [];
  const citekeys: string[] = [];
  const itemKeyMap = { ...config.itemKeyMap };
  let addedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;

  for (const item of items) {
    const refKey = `${item.libraryId}:${item.key}`;
    const prevKey = config.itemKeyMap[refKey];
    const existing =
      byCitekey.get(item.citekey.toLowerCase()) ??
      (prevKey ? byCitekey.get(prevKey.toLowerCase()) : undefined);
    const citekey = skip && existing ? existing.citekey : item.citekey;
    citekeys.push(citekey);
    itemKeyMap[refKey] = citekey;

    const trimmedEntry = item.bibtex.trim();

    if (existing) {
      if (skip || existing.text.trim() === trimmedEntry) {
        unchangedCount += 1;
      } else {
        replacements.push({
          start: existing.start,
          end: existing.end,
          text: trimmedEntry,
        });
        updatedCount += 1;
      }
    } else {
      additions.push(trimmedEntry);
      addedCount += 1;
    }
  }

  // Apply in-place replacements from right to left so indices stay valid.
  let merged = existingContent;
  replacements.sort((a, b) => b.start - a.start);
  for (const rep of replacements) {
    merged = merged.slice(0, rep.start) + rep.text + merged.slice(rep.end);
  }

  if (additions.length > 0) {
    const trimmedBase = merged.trimEnd();
    const prefix = trimmedBase.length > 0 ? `${trimmedBase}\n\n` : "";
    merged = `${prefix}${additions.join("\n\n")}\n`;
  }

  return {
    mergedBibtex: merged,
    citekeys,
    addedCount,
    updatedCount,
    unchangedCount,
    totalItems: items.length,
    itemKeyMap,
  };
}

function findBibtexEntryRanges(
  source: string,
): Array<{ citekey: string; start: number; end: number; text: string }> {
  const entries: Array<{
    citekey: string;
    start: number;
    end: number;
    text: string;
  }> = [];
  const headerRe = /@([A-Za-z]+)\s*\{\s*([^,\s}]+)\s*,/g;
  for (const match of source.matchAll(headerRe)) {
    const start = match.index ?? 0;
    const entryType = (match[1] ?? "").toLowerCase();
    if (
      entryType === "comment" ||
      entryType === "preamble" ||
      entryType === "string"
    ) {
      continue;
    }
    const citekey = match[2] ?? "";
    const openBrace = source.indexOf("{", start);
    if (openBrace < 0) continue;

    let depth = 0;
    let end = source.length;
    for (let i = openBrace; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    entries.push({
      citekey,
      start,
      end,
      text: source.slice(start, end),
    });
  }
  return entries;
}

export async function handleDemoZoteroCommand(
  cmd: string,
  args: Record<string, unknown>,
  emitEvent: (event: string, payload: unknown) => Promise<void>,
): Promise<{ handled: true; value: unknown } | { handled: false }> {
  if (!cmd.startsWith("zotero_")) {
    return { handled: false };
  }

  switch (cmd) {
    case "zotero_status": {
      return {
        handled: true,
        value: buildStatus(Boolean(args.localOnly)),
      };
    }

    case "zotero_save_web_api_key": {
      hydrateGlobalStateFromStorage(demoState);
      const apiKey = String(args.apiKey ?? "").trim();
      if (!apiKey || apiKey.toLowerCase() === "invalid") {
        throw new Error("Invalid Zotero Web API key (403 Forbidden).");
      }
      demoState.webApiKey = apiKey;
      demoState.webUsername = "academic_writer";
      demoState.webUserId = "90421";
      persistGlobalStateToStorage(demoState);
      await emitEvent("zotero:config-changed", { projectRoot: null });
      return { handled: true, value: buildStatus(false) };
    }

    case "zotero_clear_web_api_key": {
      hydrateGlobalStateFromStorage(demoState);
      demoState.webApiKey = null;
      demoState.webUsername = null;
      demoState.webUserId = null;
      persistGlobalStateToStorage(demoState);
      await emitEvent("zotero:config-changed", { projectRoot: null });
      return { handled: true, value: buildStatus(false) };
    }

    case "zotero_set_connector_settings": {
      hydrateGlobalStateFromStorage(demoState);
      const patch = (args.settings ?? {}) as ZoteroConnectorSettingsPatch;
      if (patch.localPort !== undefined) {
        if (patch.localPort === null) {
          demoState.localPort = DEFAULT_DEMO_LOCAL_PORT;
        } else if (
          typeof patch.localPort !== "number" ||
          !Number.isInteger(patch.localPort) ||
          patch.localPort < 1 ||
          patch.localPort > 65535
        ) {
          throw new Error("Local port must be between 1 and 65535.");
        } else {
          demoState.localPort = patch.localPort;
        }
      }
      if (typeof patch.extensionEnabled === "boolean") {
        demoState.extensionEnabled = patch.extensionEnabled;
      }
      if (typeof patch.localEnabled === "boolean") {
        demoState.localEnabled = patch.localEnabled;
      }
      if (typeof patch.bbtEnabled === "boolean") {
        demoState.bbtEnabled = patch.bbtEnabled;
      }
      if (typeof patch.webEnabled === "boolean") {
        demoState.webEnabled = patch.webEnabled;
      }
      if (typeof patch.mcpEnabled === "boolean") {
        demoState.mcpEnabled = patch.mcpEnabled;
      }
      if (patch.enabledTools || patch.toolToggle) {
        const names = DEMO_ZOTERO_TOOLS.map((tool) => tool.name);
        const selected = new Set(patch.enabledTools ?? demoState.enabledTools);
        if (patch.toolToggle) {
          const { name, enabled } = patch.toolToggle;
          if (patch.enabledTools || !names.includes(name))
            throw new Error("Invalid tool toggle.");
          if (enabled) selected.add(name);
          else selected.delete(name);
        }
        demoState.enabledTools = names.filter((name) => selected.has(name));
      }
      persistGlobalStateToStorage(demoState);
      await emitEvent("zotero:config-changed", { projectRoot: null });
      return { handled: true, value: buildStatus(false) };
    }

    case "zotero_get_project_config": {
      const projectRoot = String(args.projectRoot ?? "");
      return {
        handled: true,
        value: getOrCreateProjectConfig(projectRoot),
      };
    }

    case "zotero_set_project_config": {
      const projectRoot = String(args.projectRoot ?? "");
      const patch = (args.config ?? {}) as ZoteroProjectConfigPatch;
      const current = getOrCreateProjectConfig(projectRoot);
      const updated: ZoteroProjectConfig = {
        ...current,
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.scope !== undefined
          ? { scope: structuredClone(patch.scope) }
          : {}),
        ...(patch.targetBibPath !== undefined
          ? { targetBibPath: patch.targetBibPath }
          : {}),
        ...(patch.duplicateBehavior !== undefined
          ? { duplicateBehavior: patch.duplicateBehavior }
          : {}),
        ...(patch.lastSyncedAt !== undefined
          ? { lastSyncedAt: patch.lastSyncedAt }
          : {}),
        ...(patch.itemKeyMap !== undefined
          ? { itemKeyMap: { ...patch.itemKeyMap } }
          : {}),
      };
      demoState.projectConfigs.set(projectRoot, updated);
      await emitEvent("zotero:config-changed", { projectRoot });
      return { handled: true, value: structuredClone(updated) };
    }

    case "zotero_migrate_legacy": {
      return { handled: true, value: { migrated: false } };
    }

    case "zotero_browse": {
      const status = requireConnectedStatus(Boolean(args.localOnly));

      const explicitLib =
        typeof args.libraryId === "string" && args.libraryId.trim()
          ? args.libraryId.trim()
          : null;
      const tagPrefix =
        typeof args.tagPrefix === "string" && args.tagPrefix.trim()
          ? args.tagPrefix.trim().toLowerCase()
          : null;

      const collections: ZoteroCollection[] = demoState.collections
        .filter((col) => !explicitLib || col.libraryId === explicitLib)
        .map((col) => {
          const itemCount = demoState.items.filter(
            (item) =>
              item.libraryId === col.libraryId &&
              item.collections.includes(col.key),
          ).length;
          return { ...col, itemCount };
        });

      const tagCounts = new Map<string, ZoteroTag>();
      for (const item of demoState.items) {
        if (explicitLib && item.libraryId !== explicitLib) continue;
        for (const tag of item.tags) {
          if (tagPrefix && !tag.toLowerCase().startsWith(tagPrefix)) continue;
          const mapKey = `${item.libraryId}::${tag}`;
          const existing = tagCounts.get(mapKey);
          if (existing) {
            existing.itemCount = (existing.itemCount ?? 0) + 1;
          } else {
            tagCounts.set(mapKey, {
              tag,
              libraryId: item.libraryId,
              itemCount: 1,
            });
          }
        }
      }

      const projectRoot =
        typeof args.projectRoot === "string" && args.projectRoot
          ? args.projectRoot
          : null;
      const projectCfg = projectRoot
        ? getOrCreateProjectConfig(projectRoot)
        : null;

      const result: ZoteroBrowseResult = {
        status,
        libraries: structuredClone(demoState.libraries),
        collections,
        tags: Array.from(tagCounts.values()),
        ...(projectCfg
          ? { projectScope: structuredClone(projectCfg.scope) }
          : {}),
        ...(projectCfg?.targetBibPath
          ? { targetBibPath: projectCfg.targetBibPath }
          : {}),
      };
      return { handled: true, value: result };
    }

    case "zotero_search": {
      const req = (args.request ?? {}) as ZoteroSearchRequest;
      requireConnectedStatus(Boolean(req.localOnly));

      const projectCfg = req.projectRoot
        ? getOrCreateProjectConfig(req.projectRoot)
        : null;
      const effectiveScope =
        req.scopeMode ??
        (projectCfg?.scope.mode === "custom" ? "project" : "all");

      let matched = filterItemsByScope(
        demoState.items,
        projectCfg?.scope ?? null,
        effectiveScope,
        {
          libraryId: req.libraryId,
          collectionKey: req.collectionKey,
          tags: req.tags,
        },
      );

      const query = req.query?.trim().toLowerCase();
      if (query) {
        matched = matched.filter((item) => {
          const haystack = [
            item.title,
            item.citekey,
            item.year ?? "",
            item.venue ?? "",
            ...item.authors,
            ...item.tags,
            item.abstractText ?? "",
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(query);
        });
      }

      const offset = req.offset ?? 0;
      const limit = req.limit ?? 100;
      const items = matched.slice(offset, offset + limit).map(toSummary);
      const result: ZoteroSearchResult = {
        items,
        hasMore: offset + items.length < matched.length,
        totalResults: matched.length,
        effectiveScope,
      };
      return { handled: true, value: result };
    }

    case "zotero_get_items": {
      requireConnectedStatus(Boolean(args.localOnly));

      const refs = (args.items ?? []) as ZoteroItemRef[];
      const details: ZoteroItemDetail[] = [];
      for (const ref of refs) {
        const found = demoState.items.find(
          (item) => item.libraryId === ref.libraryId && item.key === ref.key,
        );
        if (found) details.push(structuredClone(found));
      }
      return { handled: true, value: details };
    }

    case "zotero_prepare_bib_merge": {
      requireConnectedStatus(false);

      const projectRoot = String(args.projectRoot ?? "");
      const existingContent = String(args.existingContent ?? "");
      const mode = (args.mode ?? "scope") as ZoteroBibMergeMode;
      const projectCfg = getOrCreateProjectConfig(projectRoot);

      let targetItems: ZoteroItemDetail[];
      if (mode === "items") {
        const refs = (args.items ?? []) as ZoteroItemRef[];
        targetItems = refs
          .map((ref) =>
            demoState.items.find(
              (item) =>
                item.libraryId === ref.libraryId && item.key === ref.key,
            ),
          )
          .filter((item): item is ZoteroItemDetail => item !== undefined);
      } else {
        targetItems = filterItemsByScope(
          demoState.items,
          projectCfg.scope,
          "project",
        );
      }

      return {
        handled: true,
        value: mergeBibtexEntries(existingContent, targetItems, projectCfg),
      };
    }

    case "zotero_record_sync": {
      const projectRoot = String(args.projectRoot ?? "");
      const current = getOrCreateProjectConfig(projectRoot);
      const updated: ZoteroProjectConfig = {
        ...current,
        targetBibPath:
          args.targetBibPath !== undefined
            ? (args.targetBibPath as string | null)
            : current.targetBibPath,
        itemKeyMap: {
          ...current.itemKeyMap,
          ...((args.itemKeyMap as Record<string, string>) ?? {}),
        },
        lastSyncedAt:
          typeof args.lastSyncedAt === "string"
            ? args.lastSyncedAt
            : new Date().toISOString(),
      };
      demoState.projectConfigs.set(projectRoot, updated);
      await emitEvent("zotero:config-changed", { projectRoot });
      return { handled: true, value: structuredClone(updated) };
    }

    default:
      return { handled: false };
  }
}
