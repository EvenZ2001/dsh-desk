window.__ModuleLoader__.load({id:'dsh-desk',factory(require){
const overlay=(()=>{
		let react = require("react");
		function pageActions(settings) {
			if (!settings?.selectionEnabled || !Array.isArray(settings.apps)) return [];
			const listed = settings.apps.some(app => {
				const name = String(app).trim().split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
				return name === "dsh next" || name === "dsh";
			});
			if (settings.filter === "allow" ? !listed : listed) return [];
			const items = [];
			for (const id of new Set(settings.actions ?? [])) {
				if (["explain", "summarize", "translate", "ask"].includes(id)) items.push({ id });
			}
			settings.custom?.forEach((item, index) => {
				if (item?.name?.trim() && item.prompt?.trim()) items.push({ id: `custom-${index}`, name: item.name.trim() });
			});
			return items;
		}

		async function openHandoffSession(ctx, sessionId, signal) {
			const workspace = ctx.get('uiWorkspace');
			if (!workspace || !pickString(sessionId)) throw Error();
			const sessions = ctx.get('sessions');
			if (!sessions?.list?.getSnapshot()?.byId?.[sessionId]) await sessions?.refresh?.();
			if (signal.aborted) return;
			workspace.openSession(sessionId);
			window.focus();
		}

		function useDeskSelection(bridge) {
			const [settings, setSettings] = react.useState(null);
			react.useEffect(() => {
				if (!settings?.pausedUntil) return;
				const timer = window.setTimeout(() => setSettings(value => value?.pausedUntil === settings.pausedUntil ? {...value, pausedUntil: 0} : value), Math.max(0, settings.pausedUntil - Date.now()));
				return () => window.clearTimeout(timer);
			}, [settings?.pausedUntil]);
			react.useEffect(() => {
				if (bridge) return;
				let pending;
				const refresh = async () => {
					pending?.abort();
					pending = new AbortController();
					const { signal } = pending;
					try {
						const response = await fetch('/api/dsh-desk/settings', { cache: 'no-store', signal });
						const data = response.ok ? await response.json() : null;
						if (!signal.aborted) setSettings(data?.settings ? {...data.settings, pausedUntil: Number(data.status?.pausedUntil) || 0} : null);
					} catch {
						if (!signal.aborted) setSettings(null);
					}
				};
				const saved = event => {
					pending?.abort();
					if (Number.isFinite(event.detail?.pausedUntil)) setSettings(prev => prev && ({...prev, pausedUntil: event.detail.pausedUntil}));
					if (typeof event.detail?.selectionEnabled === 'boolean') setSettings(prev => ({pausedUntil: prev?.pausedUntil, ...event.detail}));
					else void refresh();
				};
				void refresh();
				window.addEventListener('focus', refresh);
				window.addEventListener('dsh-desk:settings', saved);
				return () => {
					pending?.abort();
					window.removeEventListener('focus', refresh);
					window.removeEventListener('dsh-desk:settings', saved);
				};
			}, [bridge]);
			return settings;
		}
		//#region src/shared/protocol.ts
		/** 插件自有 HTTP 路由前缀（host half 注册，client half fetch）。 */
		const API_PREFIX = "/api/dsh-floating-assistant";
		const PAGE_APP = 'DSH NEXT.exe';
		function notifyExcluded(app) {
			// useDeskSelection refreshes from the host, including allow-list removals.
			window.dispatchEvent(new CustomEvent('dsh-desk:settings', {detail: {excludedApp: app}}));
		}
		async function excludePageApp(signal, failed) {
			const response = await fetch(`${API_PREFIX}/exclude`, {
				method: 'POST', headers: {'content-type': 'application/json'},
				body: JSON.stringify({app: PAGE_APP}), signal
			});
			if (!response.ok) throw Error(await responseError(response));
			if ((await response.json())?.ok !== true) throw Error(failed);
			if (!signal.aborted) notifyExcluded(PAGE_APP);
		}
		/** 一次划词请求允许的最大字符数（超出直接拒绝，避免意外把整篇文档塞给模型）。 */
		const MAX_SELECTION_LENGTH = 12e3;
		/** 上下文段落允许的最大字符数（系统级取词用 UIA 读选区所在段落，超长直接截断）。 */
		const MAX_CONTEXT_LENGTH = 4e3;
		/** 解析一帧 SSE 的 data 负载；不是本协议的帧返回 undefined。 */
		function parseRunEvent(raw) {
			try {
				const value = JSON.parse(raw);
				if (value === null || typeof value !== "object") return void 0;
				if (typeof value.type !== "string") return void 0;
				return value;
			} catch {
				return;
			}
		}
		// 两条流都以 done/error 为终点，连接关闭本身不能代表成功。
		async function readAnswerStream(body, signal, handlers) {
			const reader = body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			try {
				while (!signal.aborted) {
					const { value, done } = await reader.read();
					if (signal.aborted) return;
					buffer += decoder.decode(value, { stream: !done });
					const frames = buffer.split(/\r?\n\r?\n/);
					buffer = done ? '' : frames.pop();
					for (const frame of frames) {
						const payload = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
						if (!payload) continue;
						const event = parseRunEvent(payload);
						if (event?.type === 'session') handlers.onSession?.(event.sessionId);
						else if (event?.type === 'delta') handlers.onDelta(event.text);
						else if (event?.type === 'done') return handlers.onDone(event.text ?? '', event.sessionId, event);
						else if (event?.type === 'error') return handlers.onError(event.message || COPY$1[detectLocale()].failed);
					}
					if (done) return handlers.onError(COPY$1[detectLocale()].interrupted);
				}
			} finally {
				void reader.cancel().catch(() => {});
				reader.releaseLock();
			}
		}
		/** "跟随原文自动"（中文→英文，其余→中文）——保留旧行为的那个选项。 */
		const AUTO_LANGUAGE_ID = "auto";
		/** 可选语言（覆盖常用语种；加语言只需在这里加一行）。 */
		const LANGUAGES = [
			{
				id: "zh-Hans",
				label: "简体中文",
				prompt: "Simplified Chinese"
			},
			{
				id: "zh-Hant",
				label: "繁體中文",
				prompt: "Traditional Chinese"
			},
			{
				id: "en",
				label: "English",
				prompt: "English"
			},
			{
				id: "ja",
				label: "日本語",
				prompt: "Japanese"
			},
			{
				id: "ko",
				label: "한국어",
				prompt: "Korean"
			},
			{
				id: "fr",
				label: "Français",
				prompt: "French"
			},
			{
				id: "de",
				label: "Deutsch",
				prompt: "German"
			},
			{
				id: "es",
				label: "Español",
				prompt: "Spanish"
			},
			{
				id: "pt",
				label: "Português",
				prompt: "Portuguese"
			},
			{
				id: "ru",
				label: "Русский",
				prompt: "Russian"
			},
			{
				id: "it",
				label: "Italiano",
				prompt: "Italian"
			},
			{
				id: "nl",
				label: "Nederlands",
				prompt: "Dutch"
			},
			{
				id: "pl",
				label: "Polski",
				prompt: "Polish"
			},
			{
				id: "sv",
				label: "Svenska",
				prompt: "Swedish"
			},
			{
				id: "tr",
				label: "Türkçe",
				prompt: "Turkish"
			},
			{
				id: "uk",
				label: "Українська",
				prompt: "Ukrainian"
			},
			{
				id: "ar",
				label: "العربية",
				prompt: "Arabic"
			},
			{
				id: "he",
				label: "עברית",
				prompt: "Hebrew"
			},
			{
				id: "fa",
				label: "فارسی",
				prompt: "Persian"
			},
			{
				id: "hi",
				label: "हिन्दी",
				prompt: "Hindi"
			},
			{
				id: "bn",
				label: "বাংলা",
				prompt: "Bengali"
			},
			{
				id: "th",
				label: "ไทย",
				prompt: "Thai"
			},
			{
				id: "vi",
				label: "Tiếng Việt",
				prompt: "Vietnamese"
			},
			{
				id: "id",
				label: "Bahasa Indonesia",
				prompt: "Indonesian"
			},
			{
				id: "ms",
				label: "Bahasa Melayu",
				prompt: "Malay"
			}
		];
		/** 取语言选项（未知 id 返回 undefined）。 */
		function languageById(id) {
			return LANGUAGES.find((item) => item.id === id);
		}
		/** 解释规则默认文本。 */
		const DEFAULT_EXPLAIN_RULES = [
			"- 结合语境解释选中的文本：它指什么、在这里起什么作用。",
			"- 先用一两句话说明它的含义，再分小节说明关键概念与背景；如果是代码，说明它的作用与执行过程。",
			"- 用 Markdown 组织回答，简洁准确，不要整段复述选中的文本或上文。",
			"- 不要评论有没有提供上文、也不要说明你是怎么判断语境的，直接给出解释。",
			"- 这是一次独立请求：只解释选中的文本，不要提及或评论任何先前的对话内容。"
		].join("\n");
		/**
		* 翻译规则默认文本。
		*
		* 词/短语按词典条目给（最佳翻译 + 音标 + 其他翻译 + 术语说明），句子/段落给整段译文
		* 并额外解释其中的关键术语与缩写——这些都靠规则驱动，模型自己判断是词还是句。
		*/
		const DEFAULT_TRANSLATE_RULES = [
			"- 先判断选中的是「词/短语」还是「句子/段落」，按对应格式输出。",
			"- 词或短语：按词典条目排版——",
			"  - 第一行：**最佳翻译**（最贴合当前语境的那一个译法）。",
			"  - 第二行：读音，写成 `英 /…/　美 /…/`（国际音标；中文等非表音文字可省略这一行）。",
			"  - 空一行后给 `其他翻译`：2~4 个其他义项，每条一行，写成 `- 译法 — 词性/领域，什么时候用`。",
			"  - 如果它是关键术语或缩写：再给一小节 `术语说明`，缩写先写全称，再用一句话说明它指什么。",
			"- 句子或段落：先给完整译文；如果句中出现了关键术语、缩写或专有名词，再追加小节 `关键术语`，逐条给出全称与一句解释（没有就不写这一节，不要硬凑）。",
			"- 只输出译文与上述小节：不要前言、不要复述原文、不要说明你是怎么判断词还是句子的。",
			"- 保留原文的格式、换行、行内代码与专有名词；如果原文已经是目标语言，原样返回。"
		].join("\n");
		/** 总结规则默认文本。 */
		const DEFAULT_SUMMARIZE_RULES = [
			"- 先用一句话给出核心结论，再分「要点」小节逐条列出关键信息（每条一行，最多 5 条）。",
			"- 如果原文有明确的结构（章节、列表、对话轮次），保留它的大致层次再压缩。",
			"- 只保留原文真正说了的内容：不要补充背景知识，不要评价好坏，不要给建议。",
			"- 数字、专有名词、结论性判断必须原样保留，不要模糊成「一些」「若干」。",
			"- 用 Markdown 组织回答；原文很短时直接给一句话总结，不要硬凑要点。",
			"- 这是一次独立请求：只总结选中的文本，不要提及或评论任何先前的对话内容。"
		].join("\n");
		/** 默认设置。 */
		const DEFAULT_SETTINGS = {
			engine: "direct",
			targetLanguage: AUTO_LANGUAGE_ID,
			fallbackLanguage: AUTO_LANGUAGE_ID,
			explainRules: DEFAULT_EXPLAIN_RULES,
			translateRules: DEFAULT_TRANSLATE_RULES,
			summarizeRules: DEFAULT_SUMMARIZE_RULES,
			translateModel: null,
			explainModel: null,
			summarizeModel: null,
			crossProviderFallback: true,
			/** 兜底模型默认留空，由用户自己选；为空时不跨 provider 兜底。 */
			fallbackModel: null,
			askIncludeContext: true,
		answerStyle: "standard",
		customPersona: "",
			/** 翻译通道：bing / google 走匿名机译，llm 走下面的模型座位。 */
			translateEngine: "bing"
		};
		/** 规则文本上限（避免把提示词撑爆）。 */
		const MAX_RULES_LENGTH = 4e3;
		/**
		* 把任意输入规整成合法设置（缺项补默认、非法值丢弃）。
		* 主客两边共用：客户端在提交前也用它做一次本地校验。
		*/
		function normalizeSettings(input) {
			const raw = input ?? {};
			const language = (value, fallback) => {
				const id = typeof value === "string" ? value : "";
				if (id === "auto") return id;
				return languageById(id) === void 0 ? fallback : id;
			};
			const rules = (value, fallback) => {
				if (typeof value !== "string") return fallback;
				const text = value.replace(/\r\n/g, "\n").trim();
				if (text === "") return fallback;
				return text.length > 4e3 ? text.slice(0, MAX_RULES_LENGTH) : text;
			};
			const seat = (value) => {
				if (value === null || value === void 0 || typeof value !== "object") return null;
				const candidate = value;
				const provider = typeof candidate.provider === "string" ? candidate.provider.trim() : "";
				const model = typeof candidate.model === "string" ? candidate.model.trim() : "";
				if (provider === "" || model === "") return null;
				const effort = typeof candidate.reasoningEffort === "string" ? candidate.reasoningEffort.trim() : "";
				return {
					provider,
					model,
					...effort === "" ? {} : { reasoningEffort: effort }
				};
			};
			const number = (value, fallback, range) => {
				const parsed = typeof value === "number" ? value : NaN;
				if (!Number.isFinite(parsed)) return fallback;
				return Math.max(range.min, Math.min(range.max, Math.round(parsed)));
			};
			return {
				engine: raw.engine === "agent" ? "agent" : "direct",
				targetLanguage: language(raw.targetLanguage, DEFAULT_SETTINGS.targetLanguage),
				fallbackLanguage: language(raw.fallbackLanguage, DEFAULT_SETTINGS.fallbackLanguage),
				explainRules: rules(raw.explainRules, DEFAULT_SETTINGS.explainRules),
				translateRules: rules(raw.translateRules, DEFAULT_SETTINGS.translateRules),
				summarizeRules: rules(raw.summarizeRules, DEFAULT_SETTINGS.summarizeRules),
				translateModel: seat(raw.translateModel),
				explainModel: seat(raw.explainModel),
				summarizeModel: seat(raw.summarizeModel),
				crossProviderFallback: raw.crossProviderFallback !== false,
				fallbackModel: raw.fallbackModel === null ? null : seat(raw.fallbackModel) ?? seat(DEFAULT_SETTINGS.fallbackModel),
				askIncludeContext: raw.askIncludeContext !== false,
		answerStyle: raw.answerStyle === "concise" || raw.answerStyle === "detailed" ? raw.answerStyle : "standard",
		customPersona: typeof raw.customPersona === "string" ? raw.customPersona.replace(/\r\n/g, "\n").trim().slice(0, 500) : "",
				translateEngine: raw.translateEngine === "llm" || raw.translateEngine === "google" ? raw.translateEngine : "bing"
			};
		}
		//#endregion
		//#region src/client/api.ts
		/**
		* 浏览器半边对宿主插件路由的调用层：同源 fetch + SSE 帧解析，
		* 外加从官方 client 服务读取「当前会话/当前模型」的只读快照。
		*/
		/** 从字符串里取第一个非空字符串字段。 */
		function pickString(value) {
			return typeof value === "string" && value !== "" ? value : void 0;
		}
		/**
		* 读取当前会话的 cwd 与生效模型（与 DSH 输入框模型座位同源）。
		* 任何一步缺席都安静降级——宿主会回落到部署默认模型。
		* @param ctx - 客户端 Cordis 上下文。
		*/
		function readCurrentContext(ctx) {
			const result = {};
			try {
				const snapshot = (ctx.get?.("sessions"))?.list?.getSnapshot?.();
				const current = pickString(snapshot?.current);
				if (current === void 0) return result;
				result.sessionId = current;
				result.cwd = pickString(snapshot?.byId?.[current]?.cwd);
				const selection = ctx.get?.("modelDirectories")?.directoryFor?.(current)?.store?.getSnapshot?.()?.current;
				result.provider = pickString(selection?.provider);
				result.model = pickString(selection?.model);
			} catch {}
			return result;
		}
		/** 界面语言：与宿主 html lang / 浏览器语言一致。 */
		function detectLocale() {
			try {
				const lang = String(document?.documentElement?.lang ?? "");
				if (lang.toLowerCase().startsWith("zh")) return "zh";
				if (lang !== "") return "en";
				return String(navigator?.language ?? "zh").toLowerCase().startsWith("zh") ? "zh" : "en";
			} catch {
				return "zh";
			}
		}
		/**
		 * 非 2xx 响应转成可读错误：优先 JSON 的 message/error，其次原始文本，最后 HTTP 状态。
		 */
		async function responseError(response) {
			let raw = "";
			try {
				raw = await response.text();
			} catch {
				raw = "";
			}
			if (raw !== "") {
				try {
					const parsed = JSON.parse(raw);
					const message = typeof parsed?.message === "string" ? parsed.message : typeof parsed?.error === "string" ? parsed.error : "";
					if (message.trim() !== "") return message.trim();
				} catch {}
				const text = raw.trim();
				if (text !== "") return text.slice(0, 300);
			}
			return `HTTP ${response.status}`;
		}


		/**
		* 发起一轮划词翻译/解释。
		* @param action - 菜单动作。
		* @param text - 选中文本。
		* @param session - 由工具条转交的模型选择。
		* @param context - 选中文本所在的上下文段落（页内路径取块级元素文本；没有就传空串）。
		* @returns abort：中止本次流（宿主侧仍会跑完，除非另行调用 stop）。
		*/
		function startRun(action, text, session, context, handlers) {
			const controller = new AbortController();
			let sessionId;
			const trimmed = typeof context === "string" ? context.trim() : "";
			const request = {
				action,
				text,
				locale: detectLocale(),
				...trimmed === "" ? {} : { context: trimmed.slice(0, MAX_CONTEXT_LENGTH) },
				...session.provider === void 0 ? {} : { provider: session.provider },
				...session.model === void 0 ? {} : { model: session.model }
			};
			(async () => {
				try {
					const response = await fetch(`${API_PREFIX}/run`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(request),
						signal: controller.signal
					});
					if (!response.ok) {
						handlers.onError(await responseError(response));
						return;
					}
					if (response.body === null) {
						handlers.onError("response body is not streamable");
						return;
					}
					await readAnswerStream(response.body, controller.signal, {
						...handlers,
						onSession(id) { sessionId = id; handlers.onSession?.(id); },
						onDone(text, id, event) { sessionId = id ?? sessionId; handlers.onDone(text, sessionId, event); }
					});
				} catch (error) {
					if (controller.signal.aborted) return;
					handlers.onError(error instanceof Error ? error.message : String(error));
				}
			})();
			return {
				abort: () => controller.abort(),
				sessionId: () => sessionId
			};
		}
		/** 请求宿主停止某条会话上正在跑的一轮（与官方 Stop 走同一条 agent.cancel）。 */
		async function stopRun(sessionId) {
			if (sessionId === void 0) return;
			try {
				await fetch(`${API_PREFIX}/stop`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ sessionId })
				});
			} catch {}
		}
		/** 「问一问」引用里上文的最大长度：输入框不是阅读器，带一个自然段就够。 */
		const ASK_CONTEXT_LIMIT = 1500;
		/**
		* 这次「问一问」该不该附带上文、附多少。
		*
		* 会话里的 agent 看不到你刚在哪儿读的这段文字，碎片（术语、半句代码、代词）
		* 没有上文就只能反问。但两种情况带上反而是噪音：
		* - 选区本身就覆盖了整段（上文 ≈ 选区）；
		* - 上文只比选区多几个字（比如只多了一个句号）。
		* 其余情况截到 {@link ASK_CONTEXT_LIMIT}，避免把输入框撑得太长。
		* @param text - 选中的原文。
		* @param context - 选区所在的段落（没有就传空）。
		* @returns 要附上的上文；空串表示不附。
		*/
		function contextForQuote(text, context) {
			const plain = typeof context === "string" ? context.replace(/\r\n?/g, "\n").trim() : "";
			if (plain === "") return "";
			const source = String(text).replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");
			if (plain === source) return "";
			if (source !== "" && plain.length <= source.length * 1.15 + 16) return "";
			return plain.length > ASK_CONTEXT_LIMIT ? plain.slice(0, ASK_CONTEXT_LIMIT) : plain;
		}
		/**
		* 把选中的文字包成"引用"放进输入框的形式。
		*
		* 每行加 `> ` 前缀、末尾空一行：用户接在引用下面直接提问，读起来就是
		* 一条引用 + 一个问题（DSH 输入框是纯文本，没有引用块，这是最接近的形态）。
		* 上下文（选区所在的段落）作为第二段引用附在后面，并显式标注"仅作语境"，
		* 免得模型把它当成要回答的内容。
		* @param text - 选中的原文。
		* @param context - 选区所在的段落（没有就传空，行为与旧版一致）。
		* @returns 可直接填进输入框的草稿。
		*/
		function quoteForInput(text, context) {
			const normalized = String(text).replace(/\r\n?/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");
			const quoted = normalized.split("\n").map((line) => line === "" ? ">" : `> ${line}`).join("\n");
			const extra = contextForQuote(normalized, context);
			if (extra === "") return `${quoted}\n\n`;
			const quotedExtra = extra.split("\n").map((line) => line === "" ? ">" : `> ${line}`).join("\n");
			return `${quoted}\n\n> 上文（仅作语境，不必回答）：\n${quotedExtra}\n\n`;
		}
		//#endregion
		//#region src/client/icons.tsx
		/** 统一的 20px 线性图标，不依赖宿主图标版本。 */
		const paths = {
			selection: "M7 3H4a1 1 0 0 0-1 1v3m10-4h3a1 1 0 0 1 1 1v3M3 13v3a1 1 0 0 0 1 1h3m10-4v3a1 1 0 0 1-1 1h-3M7 7h6M10 7v6m-2 0h4",
			language: "M3 5h10M8 3v2m3 0c-1 5-4 8-8 10m2-7c1 3 3 5 6 6m1 3 3-8 3 8m-5-3h4",
			model: "M6 5h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm2 3h4v4H8V8ZM8 2v3m4-3v3M8 15v3m4-3v3M2 8h3m-3 4h3m10-4h3m-3 4h3",
			rules: "M5 3h8l3 3v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v4h4M7 10h6m-6 3h4",
			sparkle: "m10 3 2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Z",
			list: "M7 5h10M7 10h10M7 15h7M3.5 5h.01M3.5 10h.01M3.5 15h.01",
			check: "m5 10 3 3 7-7",
			chevron: "m7 8 3 3 3-3",
			arrow: "M4 10h12m-4-4 4 4-4 4"
		};
		function ToolIcon({ name, size = 20 }) {
			return (0, react.createElement)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 20 20",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.5,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": true
			}, (0, react.createElement)("path", { d: paths[name] }));
		}
		//#endregion
		//#region src/client/overlay.tsx

				/** 界面文案。 */
		const COPY$1 = {
			zh: {
				explain: "解释",
				translate: "翻译",
				summarize: "总结",
				ask: "问一问",
				toolbar: "划词工具",
				more: '更多划词选项', exclude: '排除当前应用', dismiss: '关闭本次', cancel: '取消', confirm: '确认排除',
				excludeHint: '排除 DSH NEXT.exe 后，DSH 内的划词工具将停用。可在桌面助手设置的应用名单中恢复。',
				excluded: '已在 DSH 中停用划词', paused: '已暂停划词 15 分钟',
				askHint: "打开侧卡提问",
				askPlaceholder: "输入你的问题，Enter 发送，Shift+Enter 换行",
				askIntro: "在下方输入问题，就选中的文字提问。",
				defaultQuestion: "解释这段文字，并列出关键概念。",
				send: "发送",
				awaiting: "等待提问",
				panelExplain: "解释",
				panelTranslate: "翻译",
				panelSummarize: "总结",
				panelAsk: "问一问",
				expand: "展开原文",
				collapse: "收起原文",
				running: "生成中…",
				done: "完成",
				failed: "失败",
				interrupted: "连接已中断，回答未完成。请重试。",
				copy: "复制",
				copySource: "复制原文",
				cardFailed: "无法打开划词窗口",
				copied: "已复制",
				copyCode: "复制代码",
				copiedCode: "代码已复制",
				noCode: "答案里没有代码块",
				copyFailed: "复制失败",
				insert: "插入输入框",
				inserted: "已插入输入框",
				insertFailed: "没找到可插入的输入框",
				handoffCopied: "没有可填入的输入框，引用已复制到剪贴板",
				locate: "定位原文",
				locateFailed: "找不到原文位置",
				followUp: "继续追问",
				continueChat: "到 DSH 继续 ↗", transferred: "已转至 DSH", transferFailed: "未能打开 DSH 会话，请重试。",
				pin: "固定卡片，点击外部不关闭", unpin: "取消固定", pause: "暂停划词 15 分钟", resume: "恢复划词", drag: "拖动移动，双击复位",
				close: "关闭",
				stop: "停止",
				fold: "折叠",
				unfold: "展开",
				minimize: "最小化",
				restore: "恢复",
				selection: "选中内容",
				selectionEmpty: "（这次没有携带选中内容）",
				empty: "（没有文本输出）"
			},
			en: {
				explain: "Explain",
				translate: "Translate",
				summarize: "Summarize",
				ask: "Ask",
				toolbar: "Selection tools",
				more: 'More selection options', exclude: 'Exclude current app', dismiss: 'Dismiss this time', cancel: 'Cancel', confirm: 'Exclude',
				excludeHint: 'Excluding DSH NEXT.exe disables selection tools in DSH. Restore them in the Desktop Assistant app list.',
				excluded: 'Selection tools disabled in DSH', paused: 'Selection tools paused for 15 minutes',
				askHint: "Open the side card to ask",
				askPlaceholder: "Ask anything — Enter to send, Shift+Enter for a new line",
				askIntro: "Type a question below to ask about the selected text.",
				defaultQuestion: "Explain this passage and list the key concepts.",
				send: "Send",
				awaiting: "Waiting for a question",
				panelExplain: "Explain",
				panelTranslate: "Translate",
				panelSummarize: "Summarize",
				panelAsk: "Ask",
				expand: "Show source",
				collapse: "Hide source",
				running: "Generating…",
				done: "Done",
				failed: "Failed",
				interrupted: "Connection interrupted before the answer finished. Please retry.",
				copy: "Copy",
				copySource: "Copy source",
				cardFailed: "Could not open the selection window",
				copied: "Copied",
				copyCode: "Copy code",
				copiedCode: "Code copied",
				noCode: "No code block in the answer",
				copyFailed: "Copy failed",
				insert: "Insert",
				inserted: "Inserted into the composer",
				insertFailed: "Could not find the composer",
				handoffCopied: "No composer available — quote copied to clipboard",
				locate: "Locate",
				locateFailed: "Could not locate the source",
				followUp: "Follow up",
				continueChat: "Continue in DSH ↗", transferred: "Sent to DSH", transferFailed: "Could not open the DSH session. Try again.",
				pin: "Keep open on outside click", unpin: "Unpin", pause: "Pause selection tools for 15 minutes", resume: "Resume selection tools", drag: "Drag to move, double-click to reset",
				close: "Close",
				stop: "Stop",
				fold: "Collapse",
				unfold: "Expand",
				minimize: "Minimize",
				restore: "Restore",
				selection: "Selected text",
				selectionEmpty: "(no selected text was carried over)",
				empty: "(no text output)"
			}
		};
		/** 浮出条触发/几何参数（契约 §3.2）。 */
		const FLOAT_DEBOUNCE_MS = 200;
		const FLOAT_GAP = 8;
		const FLOAT_INSET = 8;
		/** 浮出条估算尺寸：渲染后还会按真实矩形再夹一次（见 Overlay 里的测量校正）。 */
		const FLOAT_EST_W = 252;
		const FLOAT_EST_H = 40;
		const TOAST_MS = 2e3;
		const viewport = () => ({
			w: typeof window === "undefined" ? 1280 : window.innerWidth,
			h: typeof window === "undefined" ? 800 : window.innerHeight
		});
		function clamp(value, min, max) {
			return Math.min(Math.max(value, min), Math.max(min, max));
		}
		/**
		* 选区签名：判断"这是不是已经弹过菜单的那一份选区"。
		*
		* 为什么需要它：菜单收起之后，页面的选区**还在**。用户随后在任何地方按下鼠标再松开
		* （mouseup 事件照样进来、选区也没变），旧实现会拿这份旧选区再弹一次菜单——表现就是
		* "选中一次之后，到哪里拖菜单都会冒出来"。所以菜单只认**新的**选区：同一份选区弹过一次
		* 就不再弹，直到选区变了（用户重新划词）。
		*
		* 签名取"起点/终点在 DOM 里的位置 + 文本"，因此同一处同样的文字算同一份选区。
		*/
		function selectionSignature(range, text) {
			const pathOf = (node, offset) => {
				const parts = [];
				let current = node;
				while (current !== null && current.parentNode !== null) {
					parts.push(Array.prototype.indexOf.call(current.parentNode.childNodes, current));
					current = current.parentNode;
				}
				return parts.reverse().join(".") + ":" + offset;
			};
			const snippet = text.slice(0, 120);
			return pathOf(range.startContainer, range.startOffset) + "-" + pathOf(range.endContainer, range.endOffset) + "|" + text.length + "|" + snippet;
		}
		function hitsSelection(lines, x, y) {
			return lines.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
		}
		function selectionGesture(start, end) {
			const dragged = Math.hypot(end.clientX - start.x, end.clientY - start.y) >= 2;
			if (!dragged && !start.multi && !start.shift && end.pointerType !== 'touch') return null;
			return {start, dragged, x: end.clientX, y: end.clientY};
		}
		function isNewGesture(gesture, info) {
			if (!gesture || !info || gesture.start.before === info.signature) return false;
			// Glyph bounds can be a few pixels inside both drag endpoints (line spacing, snapping).
			const near = (x, y) => info.lines.some(r => x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6);
			return near(gesture.x, gesture.y) || (gesture.dragged && near(gesture.start.x, gesture.start.y));
		}
		// Read the settled range, not the provisional one seen in the pointerup capture phase.
		function waitForSelection(gesture, read, show, clock = window) {
			let retries = 2;
			const check = () => {
				const info = read();
				if (isNewGesture(gesture, info)) show(info);
				else if (retries-- > 0) timer = clock.setTimeout(check, FLOAT_DEBOUNCE_MS);
				else show(null);
			};
			let timer = clock.setTimeout(check, FLOAT_DEBOUNCE_MS);
			return () => clock.clearTimeout(timer);
		}
		function visibleLines(rects, view) {
			return Array.from(rects).filter(r => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < view.w && r.top < view.h);
		}
		/** 输入类元素：在这些地方划词不弹菜单（避免和编辑器/输入框打架）。 */
		function isEditableTarget(node) {
			let element = node instanceof Element ? node : node?.parentElement ?? null;
			while (element !== null) {
				const tag = element.tagName.toLowerCase();
				if (tag === "input" || tag === "textarea" || tag === "select") return true;
				if (element.isContentEditable) return true;
				element = element.parentElement;
			}
			return false;
		}
		/**
		* 页内划词的"上下文"：选区所在的块级元素文本。
		*
		* 与系统级取词（伴生进程用 UIA 读段落）对齐：解释/翻译时一起交给 agent，
		* 让回答落在语境里；块级元素抓不到或与选区等价时返回空串。
		*/
		function contextForRange(range, selected) {
			try {
				const node = range.commonAncestorContainer;
				const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
				if (element === null) return "";
				const text = ((element.closest("p, li, td, th, pre, blockquote, dd, dt, figcaption, article, section") ?? element).textContent ?? "").replace(/\s+/gu, " ").trim();
				const needle = selected.trim();
				if (text === "" || needle === "" || text === needle || !text.includes(needle)) return "";
				return text.slice(0, MAX_CONTEXT_LENGTH);
			} catch {
				return "";
			}
		}
		/**
		* 读取当前选区，排除折叠、纯空白、无矩形的选区；允许选中单字。
		* @returns 选区信息；不满足触发条件时返回 null。
		*/
		function readSelection() {
			try {
				const selection = window.getSelection?.();
				if (selection === null || selection === void 0 || selection.rangeCount === 0 || selection.isCollapsed) return null;
				const text = selection.toString().trim();
				if (!text) return null;
				const range = selection.getRangeAt(0);
				if (isEditableTarget(range.startContainer) || isEditableTarget(range.endContainer)) return null;
				const lines = visibleLines(range.getClientRects(), viewport());
				if (!lines.length) return null;
				const box = lines[lines.length - 1];
				return {
					lines,
					text: text.slice(0, MAX_SELECTION_LENGTH),
					context: contextForRange(range, text),
					node: range.commonAncestorContainer,
					signature: selectionSignature(range, text),
					rect: {
						left: box.left,
						top: box.top,
						right: box.right,
						bottom: box.bottom,
						width: box.width,
						height: box.height
					}
				};
			} catch {
				return null;
			}
		}
		/**
		* 浮出条落点：选区外接矩形下方 8px；纵向放不下就翻到选区上方；
		* 从末行右端向右排，渲染后按真实尺寸再夹进视口。
		*/
		function placeFloat(rect, width = FLOAT_EST_W, height = FLOAT_EST_H, box = viewport()) {
			const x = clamp(rect.right ?? rect.left + rect.width, FLOAT_INSET, box.w - FLOAT_INSET - width);
			const below = rect.bottom + (rect.gap ?? FLOAT_GAP);
			const above = rect.top - FLOAT_GAP - height;
			const maxY = box.h - FLOAT_INSET - height;
			const preferAbove = below > maxY && rect.top > box.h - rect.bottom;
			return { x, y: clamp(preferAbove ? above : below, FLOAT_INSET, maxY) };
		}
		/** 提取 Markdown 里的 ``` 代码块正文（按出现顺序；没有则返回空数组）。 */
		function extractCodeBlocks(markdown) {
			const blocks = [];
			if (typeof markdown !== "string" || markdown === "") return blocks;
			const pattern = /```[^\n]*\n([\s\S]*?)```/g;
			let match = pattern.exec(markdown);
			while (match !== null) {
				const body = match[1];
				if (typeof body === "string" && body.trim() !== "") blocks.push(body.replace(/\s+$/, ""));
				match = pattern.exec(markdown);
			}
			return blocks;
		}
		/**
		* 找 DSH 当前的输入框：优先 Lexical 编辑器（data-lexical-editor），
		* 其次取视口里面积最大的可见 textarea / contenteditable。
		*/
		function findComposer() {
			try {
				const nodes = document.querySelectorAll("textarea, [contenteditable=\"true\"], [contenteditable=\"\"]");
				let best = null;
				let bestScore = -Infinity;
				for (const node of nodes) {
					if (node.closest("[data-dst-role], .dst-root, .dst-set-section") !== null) continue;
					if (node.disabled === true || node.readOnly === true) continue;
					if (node.getAttribute("aria-hidden") === "true") continue;
					const rect = node.getBoundingClientRect();
					if (rect.width < 80 || rect.height < 18) continue;
					const style = window.getComputedStyle(node);
					if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
					const lexical = node.getAttribute("data-lexical-editor") === "true";
					const bottom = rect.bottom > window.innerHeight * 0.55 ? 1 : 0;
					const score = (lexical ? 1e6 : 0) + bottom * 1e4 + Math.min(rect.width * rect.height, 1e5) / 1e3;
					if (score > bestScore) {
						best = node;
						bestScore = score;
					}
				}
				return best;
			} catch {
				return null;
			}
		}
		/**
		* 把文本插入 DSH 当前输入框（只写值 + 派发 input 事件，绝不发送）。
		* Lexical 富文本不认直接改 DOM（会被编辑器状态覆盖），只认 paste（与 quote 插入同一策略）。
		* @returns 成功插入 true；找不到输入框或插入失败 false。
		*/
		function insertIntoComposer(text) {
			const value = String(text);
			if (value === "") return false;
			const element = findComposer();
			if (element === null) return false;
			try {
				element.focus();
			} catch {}
			if (element.tagName === "TEXTAREA") {
				try {
					const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
					const current = element.value;
					const start = typeof element.selectionStart === "number" ? element.selectionStart : current.length;
					const end = typeof element.selectionEnd === "number" ? element.selectionEnd : current.length;
					const before = current.slice(0, start);
					const after = current.slice(end);
					const glue = before === "" || before.endsWith("\n") ? "" : "\n\n";
					const next = before + glue + value + after;
					if (typeof setter === "function") setter.call(element, next);
					else element.value = next;
					const caret = before.length + glue.length + value.length;
					element.setSelectionRange(caret, caret);
					element.dispatchEvent(new Event("input", { bubbles: true }));
					return true;
				} catch {
					return false;
				}
			}
			if (element.isContentEditable === true) {
				try {
					const range = document.createRange();
					range.selectNodeContents(element);
					range.collapse(false);
					const selection = window.getSelection?.();
					selection?.removeAllRanges();
					selection?.addRange(range);
					if (element.getAttribute("data-lexical-editor") === "true") {
						const data = new DataTransfer();
						data.setData("text/plain", value);
						element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
						return true;
					}
					element.textContent = (element.textContent ?? "") + value;
					element.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
					return true;
				} catch {
					return false;
				}
			}
			return false;
		}
		/**
		* 侧卡问答的一轮流：POST /ask/side（首轮）或 /ask/side/followup（追问）。
		* 事件与 /run 同构：session → delta... → done | error（契约 §2）。
		* @returns {{ abort: () => void }}
		*/
		function startAskSide(payload, followUp, handlers) {
			const controller = new AbortController();
			const path = followUp === true ? `${API_PREFIX}/ask/side/followup` : `${API_PREFIX}/ask/side`;
			(async () => {
				try {
					const response = await fetch(path, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(payload),
						signal: controller.signal
					});
					if (!response.ok) {
						handlers.onError(await responseError(response));
						return;
					}
					if (response.body === null) {
						handlers.onError("response body is not streamable");
						return;
					}
					await readAnswerStream(response.body, controller.signal, handlers);
				} catch (error) {
					if (controller.signal.aborted) return;
					handlers.onError(error instanceof Error ? error.message : String(error));
				}
			})();
			return { abort: () => controller.abort() };
		}
		/** 释放侧卡的 ask 会话（关闭卡片时尽力而为，失败不打扰用户）。 */
		function closeAskSide(sessionId) {
			if (typeof sessionId !== "string" || sessionId === "") return;
			try {
				fetch(`${API_PREFIX}/ask/side/close`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ sessionId })
				}).catch(() => void 0);
			} catch {}
		}
		/** 内置图标兜底（官方原语缺席时使用）。 */
		function fallbackIcon(path, size) {
			return (0, react.createElement)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.4,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": true
			}, (0, react.createElement)("path", { d: path }));
		}
		const FALLBACK_PATHS = {
			lens: "M7 2.6a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM10 9.8 13.9 13.7",
			doc: "M4.2 2.4h4.4l3.2 3.2v7.6H4.2zM8.6 2.4v3.2h3.2M6 8.2h4M6 10.6h4M6 12.8h2.4",
			translate: "M2.6 5.6h9.8M9.9 3.3l2.5 2.3-2.5 2.3M13.4 10.4H3.6M6.1 8.1 3.6 10.4l2.5 2.3",
			sparkle: "M8 2.2 9.3 6 13 7.3 9.3 8.6 8 12.4 6.7 8.6 3 7.3 6.7 6z",
			ask: "M3.6 3.2h8.8a1.4 1.4 0 0 1 1.4 1.4v5a1.4 1.4 0 0 1-1.4 1.4H7.6L4.4 13.4v-2.4H3.6a1.4 1.4 0 0 1-1.4-1.4v-5a1.4 1.4 0 0 1 1.4-1.4z",
			globe: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2.6 8h10.8M8 2.2c1.6 1.6 2.4 3.6 2.4 5.8S9.6 12.2 8 13.8C6.4 12.2 5.6 10.2 5.6 8S6.4 3.8 8 2.2z",
			list: "M6 4h8M6 8h8M6 12h5.5M3 4h.01M3 8h.01M3 12h.01",
			copy: "M6 2.8h5.2a1 1 0 0 1 1 1V9M4.8 5.2h5.2a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4.8a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z",
			close: "M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6",
			chevronUp: "M4 9.6 8 5.8l4 3.8",
			minus: "M4 8h8",
			pin: "M6 2h4M6.5 2v4L4 9h8L9.5 6V2M8 9v5",
			pause: "M6 4v8M10 4v8",
			more: 'M3 8h.4M7.8 8h.4M12.6 8h.4',
			exclude: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM4 4l8 8',
			grip: "M6 4h.3M10 4h.3M6 8h.3M10 8h.3M6 12h.3M10 12h.3",
			chevronDown: "M4 6.4 8 10.2l4-3.8",
			stop: "M5 5h6v6H5z"
		};
		function icon(name, size = 16) {

			return fallbackIcon(FALLBACK_PATHS[name], size);
		}
		async function copyText(text) {
			if (window.deskCard?.copy) return window.deskCard.copy(text);
			await navigator.clipboard.writeText(text);
		}
/**
		* 本地 Markdown 渲染兜底：官方 MarkdownText 缺席时，按原生面板的排版风格
		* 渲染标题 / 粗体 / 行内代码与行内公式 / 代码块 / 列表 / 引用 / 表格 / 分隔线。
		* 只是"够用"的子集，不追求完整 CommonMark。
		*/
const mdH = react.createElement;
function parseMdBlocks(text) {
	const lines = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");
	const blocks = [];
	const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
	const splitRow = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
	let i = 0;
	while (i < lines.length) {
		const trimmed = lines[i].trim();
		if (trimmed === "") { i++; continue; }
		const fence = trimmed.match(/^\`\`\`([^\`]*)$/);
		if (fence !== null) {
			const body = [];
			i++;
			while (i < lines.length && lines[i].trim() !== "\`\`\`") { body.push(lines[i]); i++; }
			i++;
			blocks.push({ kind: "code", text: body.join("\n") });
			continue;
		}
		const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
		if (heading !== null) { blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] }); i++; continue; }
		if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { blocks.push({ kind: "hr" }); i++; continue; }
		if (trimmed.startsWith(">")) {
			const parts = [];
			while (i < lines.length && lines[i].trim().startsWith(">")) { parts.push(lines[i].trim().replace(/^>\s?/, "")); i++; }
			blocks.push({ kind: "quote", text: parts.join("\n") });
			continue;
		}
		if (/^[-*+]\s+/.test(trimmed)) {
			const items = [];
			while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) { items.push(lines[i].trim().replace(/^[-*+]\s+/, "")); i++; }
			blocks.push({ kind: "bullet", items });
			continue;
		}
		if (/^\d{1,3}[.)]\s+/.test(trimmed)) {
			const items = [];
			while (i < lines.length && /^\d{1,3}[.)]\s+/.test(lines[i].trim())) { items.push(lines[i].trim().replace(/^\d{1,3}[.)]\s+/, "")); i++; }
			blocks.push({ kind: "ordered", items });
			continue;
		}
		if (trimmed.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
			const head = splitRow(trimmed);
			i += 2;
			const rows = [];
			while (i < lines.length && lines[i].trim().includes("|")) { rows.push(splitRow(lines[i].trim())); i++; }
			blocks.push({ kind: "table", head, rows });
			continue;
		}
		const paragraph = [trimmed];
		i++;
		while (i < lines.length) {
			const next = lines[i].trim();
			if (next === "" || /^\`\`\`/.test(next) || /^#{1,6}\s/.test(next) || /^[-*+]\s+/.test(next) || /^\d{1,3}[.)]\s+/.test(next) || next.startsWith(">") || /^(-{3,}|\*{3,}|_{3,})$/.test(next)) break;
			paragraph.push(next);
			i++;
		}
		blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
	}
	return blocks;
}
function renderInlineMd(text) {
	const out = [];
	const pattern = /(\*\*[^*]+\*\*|\`[^\`]+\`|\$[^$\n]+\$|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g;
	let last = 0;
	let seq = 0;
	let match = pattern.exec(text);
	const pushText = (value) => {
		if (value === "") return;
		const parts = value.split("\n");
		parts.forEach((part, index) => {
			if (index > 0) out.push(mdH("br", { key: "md-br-" + seq++ }));
			if (part !== "") out.push(part);
		});
	};
	while (match !== null) {
		pushText(text.slice(last, match.index));
		const token = match[0];
		if (token.startsWith("**")) out.push(mdH("strong", { key: "md-b-" + seq++ }, token.slice(2, -2)));
		else if (token.startsWith("\`")) out.push(mdH("code", { key: "md-c-" + seq++, className: "dst-md-inline-code" }, token.slice(1, -1)));
		else if (token.startsWith("\$")) out.push(mdH("code", { key: "md-m-" + seq++, className: "dst-md-inline-math" }, token.slice(1, -1)));
		else {
			const link = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
			if (link === null) out.push(token);
			else out.push(mdH("a", { key: "md-a-" + seq++, href: link[2], target: "_blank", rel: "noreferrer noopener", className: "dst-md-link" }, link[1]));
		}
		last = match.index + token.length;
		match = pattern.exec(text);
	}
	pushText(text.slice(last));
	return out;
}
function renderLocalMarkdown(text, streaming) {
	const blocks = parseMdBlocks(text);
	const nodes = blocks.map((block, index) => {
		const key = "md-" + index;
		if (block.kind === "code") return mdH("pre", { key, className: "dst-md-code" }, mdH("code", null, block.text));
		if (block.kind === "heading") {
			const level = Math.max(1, Math.min(4, block.level));
			return mdH("h" + level, { key, className: "dst-md-h dst-md-h" + level }, ...renderInlineMd(block.text));
		}
		if (block.kind === "hr") return mdH("hr", { key, className: "dst-md-hr" });
		if (block.kind === "quote") return mdH("blockquote", { key, className: "dst-md-quote" }, ...renderInlineMd(block.text));
		if (block.kind === "bullet") return mdH("ul", { key, className: "dst-md-list" }, ...block.items.map((item, itemIndex) => mdH("li", { key: itemIndex }, ...renderInlineMd(item))));
		if (block.kind === "ordered") return mdH("ol", { key, className: "dst-md-list" }, ...block.items.map((item, itemIndex) => mdH("li", { key: itemIndex }, ...renderInlineMd(item))));
		if (block.kind === "table") return mdH("div", { key, className: "dst-md-tablewrap" }, mdH("table", { className: "dst-md-table" }, mdH("thead", null, mdH("tr", null, ...block.head.map((cell, cellIndex) => mdH("th", { key: cellIndex }, ...renderInlineMd(cell))))), mdH("tbody", null, ...block.rows.map((row, rowIndex) => mdH("tr", { key: rowIndex }, ...row.map((cell, cellIndex) => mdH("td", { key: cellIndex }, ...renderInlineMd(cell))))))));
		return mdH("p", { key, className: "dst-md-p" }, ...renderInlineMd(block.text));
	});
	if (streaming) nodes.push(mdH("span", { key: "md-caret", className: "dst-caret" }));
	return mdH("div", { className: "dst-md" }, ...nodes);
}
		function renderMarkdown(text, streaming) {
			return renderLocalMarkdown(text, streaming);
		}
		/** 面板标题：按动作取文案。 */
		function actionTitle(action, copy) {
			if (action === "translate") return copy.panelTranslate;
			if (action === "summarize") return copy.panelSummarize;
			return copy.panelExplain;
		}
		/** 面板标题旁的小图标：与菜单项保持一致。 */
		function actionIcon(action) {
			if (action === "translate") return "translate";
			if (action === "summarize") return "doc";
			return "lens";
		}
		/**
		* 选区浮出条 + 侧卡（注册进 shell.overlay 的那一个 React 组件）。
		*
		* 交互（契约 docs/ask-side-contract.md §3）：
		* - 页面里选中文字（selectionchange 去抖 200ms）→ 选区下方 8px 浮出小工具条：
		*   `解释 | 总结 | 翻译 | 问一问`；越界翻到上方，水平居中并夹在视口内。
		* - 解释/总结/翻译 → 选区旁卡片流式作答（复用 POST /run）；问一问 →
		*   侧卡打开提问框，走 POST /ask/side 与 /ask/side/followup（SSE）。
		* - 结果操作：复制、复制代码块、插入 DSH 当前输入框（只写值不发送）、定位原文高亮 2 秒。
		* - 滚动 / resize / 点到别处收起浮出条；Esc 关闭侧卡。
		* @param props.ctx - 客户端 Cordis 上下文。
		*/
		async function showDeskCard(toolbar, action, customName, ctx, event, failed) {
			const {text, context} = toolbar.info;
			const {provider, model} = readCurrentContext(ctx);
			// Browser screen coordinates are already DIP. Preserve negative monitor origins.
			const x = event.detail ? event.screenX - event.clientX : window.screenX;
			const y = event.detail ? event.screenY - event.clientY : window.screenY + window.outerHeight - window.innerHeight;
			const response = await fetch(`${API_PREFIX}/show-card`, {
				method: 'POST', headers: {'content-type': 'application/json'},
				body: JSON.stringify({text, context, action, customName, provider, model,
					x: Math.round(x + toolbar.x), y: Math.round(y + toolbar.y), unit: 'dip'})
			});
			if (!response.ok) throw Error(await responseError(response));
			const data = await response.json();
			if (!data?.ok) throw Error(data?.error || failed);
		}
		function Overlay(props) {
			const { ctx } = props;
			const bridge = window.deskCard;
			const settings = useDeskSelection(bridge);
			const [initial, setInitial] = react.useState(null);
			const desk = bridge ? initial : settings;
			const paused = desk?.pausedUntil > Date.now();
			const [changingPause, setChangingPause] = react.useState(false);
			const excludeRef = react.useRef(null);
			const [excluding, setExcluding] = react.useState(false);
			react.useEffect(() => () => excludeRef.current?.abort(), []);
			const confirmExclusion = async () => {
				if (excludeRef.current) return;
				const controller = excludeRef.current = new AbortController();
				setExcluding(true);
				try {
					await excludePageApp(controller.signal, copy.failed);
					if (!controller.signal.aborted) { setFloat(null); showToast(copy.excluded); }
				} catch (error) {
					if (!controller.signal.aborted) showToast(error.message || copy.failed);
				} finally { excludeRef.current = null; setExcluding(false); }
			};
			const [transferring, setTransferring] = react.useState(false);
			const transferRef = react.useRef(null);
			const actions = react.useMemo(() => bridge || paused ? [] : pageActions(desk), [bridge, desk, paused]);
			// A focus refresh returns new settings objects even when the gesture policy is unchanged.
			const triggerKey = actions.length ? (desk?.triggers ?? ['auto']).join(',') : '';
			const holdMs = Number(desk?.holdMs) || 550;
			const changePause = async minutes => {
				if (changingPause) return;
				setChangingPause(true);
				try {
					const response = await fetch('/api/dsh-desk/pause', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({minutes})});
					if (!response.ok) throw Error(await responseError(response));
					const {ok, pausedUntil} = await response.json();
					if (!ok || !Number.isFinite(pausedUntil)) throw Error(copy.failed);
					window.dispatchEvent(new CustomEvent('dsh-desk:settings', {detail: {pausedUntil}}));
					if (minutes) showToast(copy.paused);
					setFloat(null);
				} catch (error) {
					showToast(error.message || copy.failed);
				} finally { setChangingPause(false); }
			};
			const locale = (0, react.useMemo)(() => detectLocale(), []);
			const copy = COPY$1[locale];
			const [float, setFloat] = (0, react.useState)(null);
			const [card, setCard] = (0, react.useState)(null);
			const [toast, setToast] = (0, react.useState)(null);
			const [cardCollapsed, setCardCollapsed] = (0, react.useState)(false);
			const [quoteOpen, setQuoteOpen] = (0, react.useState)(false);
			const [input, setInput] = (0, react.useState)("");
			const dragRef = (0, react.useRef)(null);
			const rootRef = (0, react.useRef)(null);
			const floatRef = (0, react.useRef)(null);
			const answerRef = (0, react.useRef)(null);
			const inputRef = (0, react.useRef)(null);
			const streamRef = (0, react.useRef)(null);
			const tokenRef = (0, react.useRef)(0);
			const turnSeqRef = (0, react.useRef)(0);
			/** 卡片最新值（事件监听里读，避免闭包拿到旧 state）。 */
			const cardStateRef = (0, react.useRef)(null);
			cardStateRef.current = card;
			const copyRef = (0, react.useRef)(copy);
			copyRef.current = copy;
			const triggerRef = react.useRef(null);
			/**
			* 系统级浮层递过来的「问一问」：长轮询宿主的信箱，取到就把原文引用进会话。
			*
			* 伴生进程在别的进程里，点菜单时它碰不到这个页面——它只往宿主投一条请求，
			* 由这里取走并落到界面上。轮询挂起 20 秒（宿主那边到点回空），断了就退避重连。
			*/
			(0, react.useEffect)(() => {
				if (bridge) return;
				let stopped = false;
				let cursor = null;
				let controller = null;
				const sleep = (ms) => new Promise((resolve) => {
					const timer = window.setTimeout(resolve, ms);
					controller?.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
				});
				const loop = async () => {
					// 桌面端（`window.dshDesktop` 是桌面壳 preload 暴露的桥）与浏览器标签会同时
					// 轮询同一个信箱：带上角色，宿主才会让桌面端优先取件、并且只投一次。
					const clientRole = typeof window !== "undefined" && window.dshDesktop !== void 0 ? "desktop" : "web";
					while (!stopped) {
						controller = new AbortController();
						try {
							// cursor = null 表示"还没对齐过"：这一次只问当前游标，取走零条。
							const url = cursor === null ? `${API_PREFIX}/handoff?client=${clientRole}` : `${API_PREFIX}/handoff?since=${cursor}&client=${clientRole}`;
							const response = await fetch(url, {
								signal: controller.signal,
								cache: "no-store"
							});
							if (!response.ok) {
								await sleep(2e3);
								continue;
							}
							const payload = await response.json();
							if (typeof payload?.cursor === "number") cursor = payload.cursor;
							const items = Array.isArray(payload?.items) ? payload.items : [];
							for (const entry of items) {
								if (stopped) return;
								if (entry?.mode === 'exclude') {
									notifyExcluded(entry.app);
									continue;
								}
								if (entry?.mode === 'trigger') {
									if (document.hasFocus()) triggerRef.current?.();
									continue;
								}
								if (entry?.mode === 'continue') {
									try {
										await openHandoffSession(ctx, entry.sessionId, controller.signal);
									} catch {
										if (!stopped) showToast(copyRef.current.transferFailed);
									}
									continue;
								}
								// 契约 §1.5 / §4.1：handoff 只把引用填进当前可见输入框（只写不发），
								// 找不到输入框就复制到剪贴板并 toast —— 绝不新建会话。
								const quoteText = typeof entry?.text === "string" ? entry.text.trim() : "";
								if (quoteText !== "") {
									const quoteDraft = quoteForInput(quoteText.slice(0, MAX_SELECTION_LENGTH), typeof entry?.context === "string" ? entry.context : "");
									if (!insertIntoComposer(quoteDraft)) {
										void copyText(quoteDraft);
										showToast(copyRef.current.handoffCopied);
									}
								}
							}
							if (items.length === 0) await sleep(300);
						} catch {
							if (stopped) return;
							await sleep(2e3);
						}
					}
				};
				void loop();
				return () => {
					stopped = true;
					controller?.abort();
				};
			}, [ctx, bridge]);
			/** 所有插件 UI 都挂在这个根节点里：点它不算「点击别处」。 */
			const insideOwnUi = (node) => {
				if (node === null || node === void 0) return false;
				const element = node instanceof Element ? node : node.parentElement ?? null;
				if (element === null) return false;
				if (rootRef.current !== null && rootRef.current.contains(element)) return true;
				return element.closest("[data-dst-role], .dst-root, .dst-float, .dst-card, .dst-toast") !== null;
			};
			/** 轻提示：2 秒后自动消失（复制成功/插入失败等）。 */
			const showToast = (text) => {
				setToast({
					text,
					at: Date.now()
				});
			};
			(0, react.useEffect)(() => {
				if (toast === null) return void 0;
				const timer = window.setTimeout(() => setToast(null), TOAST_MS);
				return () => window.clearTimeout(timer);
			}, [toast]);
			/** 作废当前流（旧请求的 delta/done 不再落到新卡片上）。 */
			const invalidateStream = () => {
				tokenRef.current += 1;
				streamRef.current?.abort?.();
				streamRef.current = null;
			};
			/** 解释 / 总结 / 翻译：侧卡里复用 POST /run 的 SSE。 */
			const openRunCard = (action, info, customName) => {
				const token = tokenRef.current;
				const alive = () => tokenRef.current === token;
				setCard({
					mode: "run",
					action,
					customName,
					status: "running",
					text: "",
					error: "",
					via: "",
					source: info.text,
					context: info.context,
					sessionId: void 0,
					turns: [],
					showInput: false
				});
				streamRef.current = startRun(action, info.text, info, info.context, {
					onSession: (sessionId) => {
						if (!alive()) return;
						setCard((current) => current === null ? current : {
							...current,
							sessionId
						});
					},
					onDelta: (chunk) => {
						if (!alive()) return;
						setCard((current) => current === null ? current : {
							...current,
							text: current.text + chunk
						});
					},
					onDone: (final, sessionId, event) => {
						if (!alive()) return;
						setCard((current) => current === null ? current : {
							...current,
							status: "done",
							sessionId,
							via: typeof event?.via === "string" ? event.via : current.via,
							text: final === "" ? current.text : final
						});
					},
					onError: (message) => {
						if (!alive()) return;
						setCard((current) => current === null ? current : {
							...current,
							status: "error",
							error: message
						});
					}
				});
			};
			/** 问一问：在侧卡里打开提问框（聚焦输入框），不新建 DSH 会话。 */
			const openAskCard = (info) => {
				setCard({
					mode: "ask",
					action: "ask",
					status: "idle",
					text: "",
					error: "",
					via: "",
					source: info.text,
					context: info.context,
					sessionId: void 0,
					turns: [],
					showInput: true
				});
				window.setTimeout(() => inputRef.current?.focus(), 60);
			};
			/** 系统关闭独立窗口时不一定触发 React 卸载。 */
			const releaseCard = () => {
				transferRef.current?.abort();
				invalidateStream();
				const current = cardStateRef.current;
				if (current !== null && current.mode === "ask") closeAskSide(current.sessionId);
				cardStateRef.current = null;
			};
			const closeCard = () => {
				releaseCard();
				bridge.close();
			};
			const initRef = react.useRef(null);
			react.useEffect(() => {
				if (!bridge) return;
				let disposed = false;
				const initialize = async () => {
					try {
						const data = await (initRef.current ??= bridge.init());
						if (disposed) return;
						if (!data?.text || !data.action) throw Error(copy.cardFailed);
						const info = {...data, context: data.context ?? ''};
						setInitial(info);
						if (info.action === 'ask') openAskCard(info);
						else openRunCard(info.action, info, info.customName);
					} catch (error) {
						if (!disposed) setInitial({error: error.message || copy.cardFailed});
					}
				};
				void initialize();
				const escape = event => { if (event.key === 'Escape' && !event.isComposing) closeCard(); };
				window.addEventListener('keydown', escape);
				window.addEventListener('pagehide', releaseCard);
				return () => {
					disposed = true;
					window.removeEventListener('keydown', escape);
					window.removeEventListener('pagehide', releaseCard);
				};
			}, [bridge]);
			const beginToolbarDrag = (event) => {
				if (event.button !== 0 || dragRef.current) return;
				event.preventDefault();
				const box = float;
				const pointerId = event.pointerId;
				event.currentTarget.setPointerCapture?.(pointerId);
				const onMove = (moveEvent) => {
					const drag = dragRef.current;
					if (drag === null || moveEvent.pointerId !== pointerId) return;
					const dx = moveEvent.clientX - drag.startX;
					const dy = moveEvent.clientY - drag.startY;
					const base = drag.box;
					setFloat(current => current && {...base, x: base.x + dx, y: base.y + dy, moved: true, menu: null});
				};
				const onUp = (end) => {
					if (end?.pointerId != null && end.pointerId !== pointerId) return;
					dragRef.current = null;
					window.removeEventListener("pointermove", onMove);
					window.removeEventListener("pointerup", onUp);
					window.removeEventListener('pointercancel', onUp);
					window.removeEventListener('blur', onUp);
				};
				dragRef.current = { startX: event.clientX, startY: event.clientY, box, onUp };
				window.addEventListener("pointermove", onMove);
				window.addEventListener("pointerup", onUp);
				window.addEventListener('pointercancel', onUp);
				window.addEventListener('blur', onUp);
			};
			/** 卸载清理：中止流式请求并释放 ask 会话（宿主页面卸载也要收尾）。 */
			(0, react.useEffect)(() => () => {
				dragRef.current?.onUp();
				releaseCard();
			}, []);
			/** 追问：ask 模式直接聚焦输入框；run 模式把已有回答转成首轮，再复用同一输入框。 */
			const beginFollowUp = () => {
				const current = cardStateRef.current;
				if (current === null) return;
				if (current.mode === "ask") {
					setCard((value) => value === null ? value : {
						...value,
						showInput: true
					});
					window.setTimeout(() => inputRef.current?.focus(), 40);
					return;
				}
				invalidateStream();
				const answer = current.text;
				const error = current.error;
				const turn = answer === "" && error === "" ? null : {
					id: turnSeqRef.current += 1,
					question: current.customName ?? actionTitle(current.action, copyRef.current),
					answer,
					state: error === "" ? "done" : "error",
					error
				};
				setCard({
					...current,
					mode: "ask",
					text: "",
					error: "",
					status: turn === null ? "idle" : error === "" ? "done" : "error",
					turns: turn === null ? [] : [turn],
					seed: answer === "" ? void 0 : answer,
					showInput: true,
					// run 会话不是 ask 会话：追问必须重新开一条 /ask/side（否则宿主侧查不到 sessionId）。
					sessionId: void 0
				});
				setInput("");
				window.setTimeout(() => inputRef.current?.focus(), 40);
			};
			/** 提交追问：首轮 POST /ask/side，之后 POST /ask/side/followup。 */
			const submitAsk = () => {
				const current = cardStateRef.current;
				if (current === null || current.mode !== "ask" || current.status === "running") return;
				const question = input.trim();
				const sessionId = current.sessionId;
				const display = question === "" ? copyRef.current.defaultQuestion : question;
				const seed = typeof current.seed === "string" ? current.seed.trim() : "";
				const firstQuestion = seed === "" ? display : "上一轮回答（供参考）：" + seed.slice(0, 2000) + "\n\n新问题：" + display;
				invalidateStream();
				const token = tokenRef.current;
				const alive = () => tokenRef.current === token;
				const turnId = turnSeqRef.current + 1;
				turnSeqRef.current = turnId;
				setCard((value) => {
					if (value === null) return value;
					return {
						...value,
						status: "running",
						error: "",
						showInput: true,
						turns: [...value.turns, {
							id: turnId,
							question: display,
							answer: "",
							state: "running",
							error: ""
						}]
					};
				});
				setInput("");
				const payload = sessionId === void 0 ? {
					question: firstQuestion,
					text: current.source,
					provider: initial?.provider, model: initial?.model,
					...(current.context === "" ? {} : {
						context: current.context
					}),
					locale
				} : {
					sessionId,
					question: display
				};
				streamRef.current = startAskSide(payload, sessionId !== void 0, {
					onSession: (nextSession) => {
						if (!alive()) return;
						setCard((value) => value === null ? value : {
							...value,
							sessionId: nextSession
						});
					},
					onDelta: (chunk) => {
						if (!alive()) return;
						setCard((value) => {
							if (value === null) return value;
							return {
								...value,
								turns: value.turns.map((turn) => turn.id === turnId ? {
									...turn,
									answer: turn.answer + chunk
								} : turn)
							};
						});
					},
					onDone: (final) => {
						if (!alive()) return;
						setCard((value) => {
							if (value === null) return value;
							return {
								...value,
								status: "done",
								turns: value.turns.map((turn) => turn.id === turnId ? {
									...turn,
									state: "done",
									answer: final === "" ? turn.answer : final
								} : turn)
							};
						});
					},
					onError: (message) => {
						if (!alive()) return;
						const expired = typeof message === "string" && /session\s*expired/i.test(message);
						setCard((value) => {
							if (value === null) return value;
							return {
								...value,
								status: "error",
								error: message,
								...(expired ? { sessionId: void 0 } : {}),
								turns: value.turns.map((turn) => turn.id === turnId ? {
									...turn,
									state: "error",
									error: message
								} : turn)
							};
						});
					}
				});
			};
			const onInputKeyDown = (event) => {
				if (event.key !== "Enter" || event.shiftKey === true) return;
				if (event.isComposing === true || event.nativeEvent?.isComposing === true) return;
				event.preventDefault();
				submitAsk();
			};
			/**
			* 浮出条触发（契约 §3.2）：selectionchange 去抖 200ms；
			* 仅在一次划选结束或键盘选区变化后自动弹出。显式快捷键可重新使用当前选区。
			*/
			(0, react.useEffect)(() => {
				if (bridge) return;
				let timer = null;
				let hold = null;
				const triggers = new Set(triggerKey ? triggerKey.split(',') : []);
				const cancelHold = () => {
					if (hold) window.clearTimeout(hold.timer);
					hold = null;
				};
				let pointer = null;
				let cancelGesture = null;
				let keyboard = false;
				let expectedAuto = null;
				const clearTimer = () => {
					cancelGesture?.();
					cancelGesture = null;
					expectedAuto = null;
					if (timer !== null) {
						window.clearTimeout(timer);
						timer = null;
					}
				};
				const inspect = (expected, info = readSelection()) => {
					clearTimer();
					if (!document.hasFocus()) return;
					if (expected && expected !== info?.signature) return;
					if (info === null) {
						setFloat(null);
						return;
					}
					if (insideOwnUi(info.node) || isEditableTarget(info.node)) {
						setFloat(null);
						return;
					}
					const point = placeFloat(info.rect);
					setFloat({
						x: point.x,
						y: point.y,
						signature: info.signature, info
					});
				};
				const queueAuto = signature => {
					clearTimer();
					expectedAuto = signature;
					timer = window.setTimeout(() => inspect(signature), FLOAT_DEBOUNCE_MS);
				};
				const onSelectionChange = () => {
					cancelHold();
					if (pointer || cancelGesture) return;
					const signature = readSelection()?.signature;
					if (signature && signature === expectedAuto) return;
					clearTimer();
					if (signature && keyboard && triggers.has('auto')) queueAuto(signature);
					keyboard = false;
					setFloat(current => current?.signature === signature ? current : null);
				};
				const onPointerUp = event => {
					cancelHold();
					if (!pointer || pointer.id !== event.pointerId) return;
					const start = pointer;
					pointer = null;
					if (event.type !== 'pointerup' || insideOwnUi(event.target) || isEditableTarget(event.target)) return;
					const gesture = selectionGesture(start, event);
					if (gesture) cancelGesture = waitForSelection(gesture, readSelection, info => inspect(null, info));
				};
				const beginHold = (kind, event) => {
					if (!triggers.has(kind) || event.altKey || event.shiftKey || event.metaKey || isEditableTarget(event.target)) return;
					const info = readSelection();
					if (!info || insideOwnUi(info.node) || isEditableTarget(info.node)) return;
					if (kind === 'right' && !hitsSelection(info.lines, event.clientX, event.clientY)) return;
					const timer = window.setTimeout(() => {
						hold = null;
						inspect(info.signature);
					}, holdMs);
					hold = {timer, x: event.clientX, y: event.clientY};
				};
				const onPointerMove = event => {
					if (!hold) return;
					if (hold.x == null || Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 5) cancelHold();
				};
				const onPointerDown = (event) => {
					cancelHold();
					pointer = null;
					keyboard = false;
					clearTimer();
					if (insideOwnUi(event.target)) return;
					setFloat(null);
					if (event.button === 0 && triggers.has('auto') && !isEditableTarget(event.target)) {
						pointer = {id: event.pointerId, x: event.clientX, y: event.clientY, shift: event.shiftKey, before: readSelection()?.signature};
					}
					if (event.button === 2 && !event.ctrlKey) beginHold('right', event);
				};
				// PointerEvent.detail is zero; mouse click count is only available on mousedown.
				const onMouseDown = event => { if (pointer) pointer.multi = event.detail >= 2; };
				const onKeyDown = (event) => {
					if (event.isComposing || (event.repeat && event.key === 'Control')) return;
					cancelHold();
					if (cancelGesture) clearTimer();
					const key = typeof event.key === "string" ? event.key : "";
					keyboard = (event.shiftKey && /^(Arrow\w+|Home|End|PageUp|PageDown)$/.test(key)) || ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'a');
					if (key === "Escape") {
						pointer = null;
						clearTimer();
						if (floatRef.current?.querySelector('.dst-more-panel')) {
							event.stopPropagation();
							setFloat(current => current && {...current, menu: null});
							floatRef.current.querySelector('.dst-more-toggle')?.focus({preventScroll: true});
							return;
						}
						setFloat(null);
						return;
					}
					if (key === 'Control') beginHold('ctrl', event);
				};
				const onViewportChange = (event) => {
					cancelHold();
					if (event.type === 'scroll' && insideOwnUi(event.target)) return;
					if (event.type === 'scroll' && pointer) return;
					pointer = null;
					keyboard = false;
					clearTimer();
					setFloat(null);
				};
				setFloat(null);
				triggerRef.current = triggers.has('hotkey') ? inspect : null;
				if (triggers.size) document.addEventListener("selectionchange", onSelectionChange);
				if (triggers.has('ctrl') || triggers.has('right')) {
					document.addEventListener('pointermove', onPointerMove, true);
					document.addEventListener('keyup', cancelHold, true);
				}
				for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, onPointerUp, true);
				window.addEventListener('blur', onViewportChange);
				document.addEventListener("pointerdown", onPointerDown, true);
				document.addEventListener('mousedown', onMouseDown, true);
				document.addEventListener("keydown", onKeyDown, true);
				window.addEventListener("resize", onViewportChange);
				window.addEventListener("scroll", onViewportChange, true);
				return () => {
					clearTimer();
					cancelHold();
					triggerRef.current = null;
					document.removeEventListener('pointermove', onPointerMove, true);
					document.removeEventListener('keyup', cancelHold, true);
					for (const type of ['pointerup', 'pointercancel']) document.removeEventListener(type, onPointerUp, true);
					window.removeEventListener('blur', onViewportChange);
					document.removeEventListener("selectionchange", onSelectionChange);
					document.removeEventListener("pointerdown", onPointerDown, true);
					document.removeEventListener('mousedown', onMouseDown, true);
					document.removeEventListener("keydown", onKeyDown, true);
					window.removeEventListener("resize", onViewportChange);
					window.removeEventListener("scroll", onViewportChange, true);
				};
			}, [triggerKey, holdMs, bridge]);
			/** 浮出条渲染后用真实尺寸再夹一次视口（估算宽度只用于首帧）。 */
			(0, react.useLayoutEffect)(() => {
				if (float === null) return;
				const node = floatRef.current;
				if (node === null) return;
				const rect = node.getBoundingClientRect();
				const box = viewport();
				const info = float.info;
				const point = float.moved ? {
					x: clamp(float.x, FLOAT_INSET, box.w - FLOAT_INSET - rect.width),
					y: clamp(float.y, FLOAT_INSET, box.h - FLOAT_INSET - rect.height)
				} : placeFloat(info.rect, rect.width, rect.height, box);
				if (point.x !== float.x || point.y !== float.y) setFloat({...float, ...point});
				const panel = node.querySelector('.dst-more-panel');
				if (panel) {
					const below = box.h - rect.bottom - 14;
					const above = rect.top - 14;
					const flip = panel.scrollHeight + 2 > below && above > below;
					panel.style.maxHeight = `${Math.max(0, flip ? above : below)}px`;
					panel.style.top = flip ? 'auto' : 'calc(100% + 6px)';
					panel.style.bottom = flip ? 'calc(100% + 6px)' : 'auto';
					panel.style.right = `${Math.min(0, rect.right - FLOAT_INSET - panel.offsetWidth)}px`;
				}
			}, [float]);
			/** 答案区跟随流式输出滚到底部。 */
			(0, react.useEffect)(() => {
				const node = answerRef.current;
				if (node === null) return;
				node.scrollTop = node.scrollHeight;
			}, [card?.text, card?.turns]);
			/** 状态行文案。 */
			const statusTextOf = (state) => state.status === "running" ? copy.running : state.status === "error" ? copy.failed : state.status === "idle" ? copy.awaiting : copy.done;
			const titleOf = (state) => state.mode === "ask" ? copy.ask : state.customName ?? actionTitle(state.action, copy);
			const viaOf = (state) => state.via === "bing" ? "Bing" : state.via === "google" ? "Google" : "";
			/** 答案区：run 模式渲染一段 Markdown；ask 模式按轮次渲染问答。 */
			const renderAnswerFor = (state) => {
				if (state === null) return null;
				if (state.mode === "run") {
					if (state.text === "") {
						if (state.status === "running") return (0, react.createElement)("span", { className: "dst-caret" });
						if (state.status === "error") return (0, react.createElement)("span", { className: "dst-error" }, state.error === "" ? copy.failed : state.error);
						return (0, react.createElement)("span", { className: "dst-card-hint" }, copy.empty);
					}
					return react.createElement(react.Fragment, null,
						renderMarkdown(state.text, state.status === "running", locale),
						state.status === 'error' && react.createElement('div', { className: 'dst-error', role: 'alert' }, state.error || copy.failed));
				}
				if (state.turns.length === 0) return (0, react.createElement)("span", { className: "dst-card-hint" }, copy.askIntro);
				return state.turns.map((turn) => (0, react.createElement)("div", {
					key: turn.id,
					className: "dst-turn"
				}, (0, react.createElement)("div", { className: "dst-card-q" }, turn.question), turn.answer === "" && turn.state === "running" ? (0, react.createElement)("span", { className: "dst-caret" }) : renderMarkdown(turn.answer, turn.state === "running", locale), turn.state === "error" ? (0, react.createElement)("div", { className: "dst-error" }, turn.error === "" ? copy.failed : turn.error) : null));
			};
			const setMenu = menu => setFloat(current => current && {...current, menu});
			const option = (label, onClick, glyph) => react.createElement('button', {
				type: 'button', className: 'dst-float-btn', disabled: excluding || changingPause,
				onMouseDown: e => e.preventDefault(), onClick
			}, glyph && icon(glyph, 16), label);
			const morePanel = float?.menu && react.createElement('div', {
				className: 'dst-more-panel', role: 'group', 'aria-label': copy.more, 'aria-busy': excluding || changingPause
			}, float.menu === 'confirm' ? react.createElement(react.Fragment, null,
				react.createElement('div', {className: 'dst-exclude-hint', role: 'alert'}, copy.excludeHint),
				option(copy.cancel, () => setMenu('more')), option(copy.confirm, confirmExclusion)
			) : react.createElement(react.Fragment, null,
				option(copy.pause, () => void changePause(15), 'pause'),
				option(copy.exclude, () => setMenu('confirm'), 'exclude'),
				option(copy.dismiss, () => setFloat(null), 'close')
			));
			/** 浮出条（契约 §3.1/§3.2）。 */
			const floatNode = float === null || !actions.length ? null : (0, react.createElement)("div", {
				ref: floatRef,
				className: "dst-float",
				"data-dst-role": "float",
				role: "toolbar",
				"aria-label": copy.toolbar,
				style: {
					left: float.x,
					top: float.y
				}
			}, react.createElement('span', { className: 'dst-toolbar-grip', title: copy.drag,
				onPointerDown: event => {
					setMenu(null);
					beginToolbarDrag(event);
				},
				onDoubleClick: () => setFloat({...float, moved: false, menu: null})
			}, icon('grip', 19)), react.createElement('div', {className: 'dst-action-row'}, actions.map(({ id, name }) => {
				const ask = id === 'ask';
				const label = name ?? copy[id];
				return react.createElement('button', {
					key: id, type: 'button', className: 'dst-float-btn',
					'data-dst-action': id, title: ask ? copy.askHint : label,
					onMouseDown: event => event.preventDefault(),
					onClick: event => {
						setFloat(null);
						void showDeskCard(float, id, name, ctx, event, copy.cardFailed)
							.catch(error => showToast(error.message || copy.cardFailed));
					}
				}, icon(ask ? 'ask' : name ? 'sparkle' : actionIcon(id), 14),
				react.createElement('span', { className: 'dst-action-label' }, label));
			})), react.createElement('span', {className: 'dst-float-sep'}), react.createElement('button', {
				type: 'button', className: 'dst-float-btn dst-more-toggle', title: copy.more, 'aria-label': copy.more,
				'aria-expanded': !!float.menu, onMouseDown: event => event.preventDefault(), onClick: () => setMenu(float.menu ? null : 'more')
			}, icon('more', 18)), morePanel);
			const transfer = async (state, answer) => {
				if (transferRef.current || !answer.trim()) return;
				const controller = transferRef.current = new AbortController();
				setTransferring(true);
				try {
					const history = state.turns.filter(turn => turn.state === 'done' && turn.answer).map(({question, answer}) => ({question, answer}));
					const response = await fetch(`${API_PREFIX}/continue`, {
						method: 'POST', headers: {'content-type': 'application/json'}, signal: controller.signal,
						body: JSON.stringify({text: state.source, answer, history})
					});
					if (!response.ok) throw Error(await responseError(response));
					const data = await response.json();
					if (!data?.ok || !data.sessionId) throw Error(copy.transferFailed);
					showToast(copy.transferred);
				} catch (error) {
					if (!controller.signal.aborted) showToast(error.message || copy.transferFailed);
				} finally {
					transferRef.current = null;
					if (!controller.signal.aborted) setTransferring(false);
				}
			};
			const buildCardView = (state) => {
				const title = titleOf(state);
				const togglePin = () => {
					bridge.pin(!state.pinned);
					setCard(value => value && {...value, pinned: !state.pinned});
				};
				const collapsed = cardCollapsed;
				const collapse = () => {
					bridge.fold(!collapsed);
					setCardCollapsed(!collapsed);
				};
				const answerText = state.mode === "run" ? state.text : (() => {
					for (let index = state.turns.length - 1; index >= 0; index -= 1) {
						const turn = state.turns[index];
						if (turn.answer !== "") return turn.answer;
					}
					return "";
				})();
				const copyResult = (withCode) => {
					if (answerText.trim() === "") { showToast(copyRef.current.empty); return; }
					const payload = withCode ? extractCodeBlocks(answerText).join("\n\n") : answerText;
					if (withCode && payload === "") { showToast(copyRef.current.noCode); return; }
					copyText(payload).then(() => showToast(withCode ? copyRef.current.copiedCode : copyRef.current.copied), () => showToast(copyRef.current.copyFailed));
				};
				const quoteText = String(state.source ?? state.text ?? "");
				return (0, react.createElement)("aside", {
					className: "dst-card" + (collapsed ? " dst-card-collapsed" : ""),
					"data-dst-role": "card",
					"data-dst-active": "true",
					role: "dialog",
					"aria-label": title,
				}, (0, react.createElement)("header", {
					className: "dst-card-head",
				}, icon(state.mode === 'ask' ? 'ask' : actionIcon(state.action)), react.createElement('span', { className: 'dst-card-title' }, title),
				react.createElement('span', { className: 'dst-card-status', role: 'status', 'data-dst-role': 'status' },
					react.createElement('span', { className: 'dst-dot', 'data-state': state.status }), viaOf(state) || statusTextOf(state)),
				react.createElement('span', { className: 'dst-card-actions' }, react.createElement('button', {
					type: 'button', className: 'dst-icon-btn', title: state.pinned ? copy.unpin : copy.pin,
					'aria-label': state.pinned ? copy.unpin : copy.pin, 'aria-pressed': !!state.pinned, onClick: togglePin
				}, icon('pin')), (0, react.createElement)("button", {
					type: "button",
					className: "dst-icon-btn",
					title: collapsed === true ? copy.unfold : copy.fold,
					"aria-label": collapsed === true ? copy.unfold : copy.fold,
					onClick: collapse
				}, icon(collapsed === true ? "chevronUp" : "chevronDown", 16)), (0, react.createElement)("button", {
					type: "button",
					className: "dst-icon-btn",
					title: copy.minimize,
					"aria-label": copy.minimize,
					onClick: () => {setCardCollapsed(true);bridge.minimize()}
				}, icon("minus", 16)), (0, react.createElement)("button", {
					type: "button",
					className: "dst-icon-btn",
					title: copy.close,
					"aria-label": copy.close,
					onClick: closeCard
				}, icon("close", 16)))), collapsed === true ? null : (0, react.createElement)("div", {
					className: "dst-card-quote" + (quoteOpen ? "" : " dst-card-quote-clamped"),
					"data-dst-role": "selection",
					title: copy.selection,
					onClick: () => setQuoteOpen(value => !value)
				}, (0, react.createElement)("span", { className: "dst-card-quote-label" }, copy.selection), (0, react.createElement)("span", { className: "dst-card-quote-text" }, quoteText === "" ? copy.selectionEmpty : quoteText)), collapsed === true ? null : (0, react.createElement)("div", {
					ref: answerRef,
					className: "dst-card-answer",
					"data-dst-role": "answer"
				}, renderAnswerFor(state)), collapsed === true ? null : state.showInput === true ? (0, react.createElement)("div", { className: "dst-card-compose" }, (0, react.createElement)("textarea", {
					ref: inputRef,
					className: "dst-card-input",
					"data-dst-role": "input",
					rows: 1,
					value: input,
					placeholder: copy.askPlaceholder,
					onChange: event => setInput(event.target.value),
					onKeyDown: onInputKeyDown
				}), (0, react.createElement)("button", {
					type: "button",
					className: "dst-card-send",
					disabled: state.status === "running" || input.trim() === "",
					onClick: submitAsk
				}, copy.send)) : null, collapsed === true ? null : (0, react.createElement)("footer", { className: "dst-card-foot" }, (0, react.createElement)("button", {
					type: "button",
					className: "dst-result",
					"data-dst-result": "copy",
					disabled: state.status === "running",
					onClick: () => copyResult(false)
				}, copy.copy), answerText.includes('```') && (0, react.createElement)("button", {
					type: "button",
					className: "dst-result",
					"data-dst-result": "copy-code",
					disabled: state.status === "running",
					onClick: () => copyResult(true)
				}, copy.copyCode), (0, react.createElement)("button", {
					type: "button",
					className: "dst-result",
					'data-dst-result': 'copy-source',
					onClick: () => copyText(quoteText).then(() => showToast(copy.copied), () => showToast(copy.copyFailed))
				}, copy.copySource), (0, react.createElement)("span", { className: "dst-foot-spacer" }), !state.showInput && (0, react.createElement)("button", {
					type: "button",
					className: "dst-result dst-card-followup",
					disabled: state.status === 'running',
					onClick: beginFollowUp
				}, copy.followUp), answerText.trim() && state.status === 'done' ? react.createElement('button', {
					type: 'button', className: 'dst-result dst-card-followup', 'data-dst-result': 'continue',
					disabled: transferring, onClick: () => void transfer(state, answerText)
				}, transferring ? '…' : copy.continueChat) : null));
			};
			const toastNode = toast === null ? null : (0, react.createElement)("div", {
				className: "dst-toast",
				role: "status",
				"aria-live": "polite"
			}, toast.text);
			return (0, react.createElement)("div", {
				ref: rootRef,
				className: bridge ? 'dst-root dst-native' : 'dst-root',
				"data-style": desk?.style ?? 'dsh',
				"data-theme": desk?.theme ?? 'system'
			}, floatNode, bridge && card && buildCardView(card), toastNode,
			bridge && initial?.error && react.createElement('aside', {className: 'dst-card', role: 'alert'},
				react.createElement('button', {type: 'button', onClick: closeCard}, copy.close), initial.error),
			!bridge && paused && react.createElement('button', {type: 'button', className: 'dst-card-pill', style: {bottom: 16, right: 'auto', left: 16}, disabled: changingPause, onClick: () => void changePause(0)}, copy.resume));
		}
		//#endregion
		//#region src/client/settings.tsx
		/**
		* 设置页里的「划词工具」一页（settings.section）。
		*
		* 数据流：宿主半边持有设置文件（dsh-floating-assistant.json）与 HTTP 路由，
		* 这里只用同源 fetch 读写——不依赖官方 settings 服务，插件在任何 profile 下都能用。
		*
		* 模型下拉的候选来自官方 \`ctx.modelDirectories\`（与输入框的模型座位同一份目录），
		* 目录读不到时退化成手填 provider / model。
		*/
		/** 文案。 */
		const COPY = {
			zh: {
				title: "划词工具",
				eyebrow: "dsh-floating-assistant",
				hint: "让每一次划词，都更懂你的意思。",
				autoSave: "自动保存",
				languageTitle: "翻译偏好",
				languageDescription: "选择你习惯阅读的语言。",
				modelTitle: "模型配置",
				modelDescription: "为翻译、解释与总结分别选择合适的模型。",
				rulesTitle: "回答规则",
				rulesDescription: "微调语气、格式与内容，让回答更合心意。",
				stepSelect: "选中文字",
				stepAction: "解释、总结、翻译，或引用到会话里问一问",
				stepRead: "即刻阅读",
				explainShort: "解释规则",
				summarizeShort: "总结规则",
				translateShort: "翻译规则",
				customRules: "自定义",
				defaultRules: "默认规则",
				stepHint: "起于划词，止于读懂。",
				previewLabel: "浮层外观",
				previewSrc: "Select any sentence, then pick Explain, Summarize, or Translate.",
				previewOut: "选中即问：解释/总结/翻译在原处作答，问一问把原文（连同上文）引用进当前会话或新会话。",
				previewNote: "以上为示意，正式回答由你配置的模型生成。",
				targetLabel: "默认翻译至",
				targetHint: "自动模式下，中文译为英文，其他语言译为中文。",
				fallbackLabel: "反向目标语言",
				fallbackHint: "原文与目标语言相同时，使用此语言；自动模式下中英互译。",
				explainRulesLabel: "解释规则（交给模型的要求）",
				explainRulesHint: "每行一条要求，将直接用于生成解释。",
				summarizeRulesLabel: "总结规则（交给模型的要求）",
				summarizeRulesHint: "每行一条要求，将直接用于生成总结。",
				translateRulesLabel: "翻译规则（交给模型的要求）",
				translateRulesHint: "每行一条要求，将直接用于生成翻译。",
				restore: "恢复默认",
				translateModelLabel: "翻译使用的模型",
				explainModelLabel: "解释使用的模型",
				summarizeModelLabel: "总结使用的模型",
				modelHint: "「跟随当前会话」= 用你当前对话正在用的模型。",
				fallbackTitle: "上游过载时换 provider 兜底",
				providerFallbackHint: "同 provider 的模型都被打回（429）时，最后再试下面这个模型；选中的文字会发给该服务。",
				fallbackModelLabel: "兜底模型",
				fallbackModelHint: "建议选一个和主模型不同服务商的模型；不选则不跨 provider 兜底。",
				fallbackModelEmpty: "不设置（不跨 provider 兜底）",
				mtLabel: "翻译通道",
				mtHint: "机译走浏览器同款的匿名端点（免登录、更快），失败或超长会自动回到模型座位；解释与总结仍走模型。",
				mtBing: "Bing 机译（免费）",
				mtGoogle: "Google 机译（免费）",
				mtLlm: "AI 模型（用下面的模型座位）",
				askBlockTitle: "问一问",
				askBlockDescription: "在 DSH 里划词点「问一问」时，随问题一起交给模型的选中内容。",
				styleBlockTitle: "回答风格",
				styleBlockDescription: "统一控制解释、总结、翻译的回答长度与展开程度。",
				styleLabel: "默认风格",
				styleHint: "简洁=先给结论、不展开；详细=给依据与步骤。",
				styleConcise: "简洁",
				styleStandard: "标准",
				styleDetailed: "详细",
				personaLabel: "自定义角色（可选）",
				personaHint: "只影响语气与侧重，不改变事实与规则；最多 500 字。",
				personaPlaceholder: "例如：用耐心的老师语气解释，多用类比。",
				askContextTitle: "引用时附带上文",
				askContextHint: "把选区所在的段落作为「上文」附在引用后面，会话里的模型才知道这个词指的是什么；选区本身就是整段时会自动省略。",
				effortLabel: "推理等级",
				effortDefault: "适配器默认",
				followSession: "跟随当前会话",
				auto: "跟随原文自动（中 ↔ 英）",
				autoMirror: "自动（镜像）",
				manualHint: "暂时读不到模型目录，可直接填写 provider / model。",
				provider: "provider",
				model: "model",
				saved: "已保存",
				saving: "保存中…",
				failed: "保存失败",
				loading: "读取设置中…",
				loadFailed: "读取设置失败",
				retry: "重试"
			},
			en: {
				title: "Selection tools",
				eyebrow: "dsh-floating-assistant",
				hint: "A little more understanding, with every selection.",
				autoSave: "Auto-save on",
				languageTitle: "Translation preferences",
				languageDescription: "Read in the language that feels like home.",
				modelTitle: "Model preferences",
				modelDescription: "Choose the right model for each task.",
				rulesTitle: "Response rules",
				rulesDescription: "Fine-tune the tone, format, and level of detail.",
				stepSelect: "Select text",
				stepAction: "Explain, summarize, translate, or quote it into a conversation",
				stepRead: "Keep reading",
				explainShort: "Explanation rules",
				summarizeShort: "Summary rules",
				translateShort: "Translation rules",
				customRules: "Custom",
				defaultRules: "Default rules",
				stepHint: "It starts with a selection and ends with understanding.",
				previewLabel: "Panel preview",
				previewSrc: "Select any sentence, then pick Explain, Summarize, or Translate.",
				previewOut: "Read it on the spot — explanation, summary, or translation, without leaving the page.",
				previewNote: "Illustrative only — real answers come from the model you configure.",
				targetLabel: "Translate into",
				targetHint: "\"Follow the source\" keeps the original behaviour: Chinese → English, anything else → Chinese.",
				fallbackLabel: "Fallback target",
				fallbackHint: "Used when the selection is already in the primary target language.",
				explainRulesLabel: "Explain rules (given to the model)",
				explainRulesHint: "Sent verbatim as the \"Requirements\" block of the explain prompt, one rule per line.",
				summarizeRulesLabel: "Summary rules (given to the model)",
				summarizeRulesHint: "Sent verbatim as the \"Requirements\" block of the summary prompt, one rule per line.",
				translateRulesLabel: "Translate rules (given to the model)",
				translateRulesHint: "Sent verbatim as the \"Requirements\" block of the translate prompt, one rule per line.",
				restore: "Restore default",
				translateModelLabel: "Model for translation",
				explainModelLabel: "Model for explanation",
				summarizeModelLabel: "Model for summarization",
				modelHint: "\"Follow the current session\" uses whatever model your conversation uses.",
				fallbackTitle: "Fall back to another provider when overloaded",
				providerFallbackHint: "When every model on the primary provider keeps returning 429, try this one last; the selected text is sent to that service.",
				fallbackModelLabel: "Fallback model",
				fallbackModelHint: "Pick a model from a different vendor than the main one. Leave empty to disable cross-provider fallback.",
				fallbackModelEmpty: "Not set (no cross-provider fallback)",
				mtLabel: "Translate with",
				mtHint: "Machine translation uses the same anonymous endpoints as the browser (no login, faster); failures or oversized selections fall back to the model seats below. Explain and summarize always use the model.",
				mtBing: "Bing (free)",
				mtGoogle: "Google (free)",
				mtLlm: "AI model (seats below)",
				askBlockTitle: "Ask in chat",
				askBlockDescription: "What gets carried into the conversation when you press Ask on a selection.",
				styleBlockTitle: "Answer style",
				styleBlockDescription: "Controls the length and depth of Explain, Summarize and Translate answers.",
				styleLabel: "Default style",
				styleHint: "Concise = conclusion first; Detailed = reasoning and evidence.",
				styleConcise: "Concise",
				styleStandard: "Standard",
				styleDetailed: "Detailed",
				personaLabel: "Custom role (optional)",
				personaHint: "Affects tone and emphasis only, never facts or rules. Up to 500 characters.",
				personaPlaceholder: "e.g. Explain like a patient teacher, with analogies.",
				askContextTitle: "Attach surrounding text",
				askContextHint: "Adds the paragraph around the selection as context so the model knows what it refers to; omitted when the selection already covers that paragraph.",
				effortLabel: "Reasoning effort",
				effortDefault: "Adapter default",
				followSession: "Follow current session",
				auto: "Follow the source (zh ↔ en)",
				autoMirror: "Automatic (mirror)",
				manualHint: "The model catalog is not available yet — type provider / model directly.",
				provider: "provider",
				model: "model",
				saved: "Saved",
				saving: "Saving…",
				failed: "Save failed",
				loading: "Loading…",
				loadFailed: "Could not load settings",
				retry: "Retry"
			}
		};
		/** 语言下拉的选项（含"自动"）。 */
		function languageOptions(autoLabel) {
			return [{
				id: AUTO_LANGUAGE_ID,
				label: autoLabel
			}, ...LANGUAGES.map((item) => ({
				id: item.id,
				label: item.label + " (" + item.prompt + ")"
			}))];
		}
		/**
		* 读模型目录。
		*
		* 两个来源，按优先级用：
		* 1. 当前会话的模型座位目录（`modelDirectories.directoryFor(sessionId)`）——与输入框同一份，
		*    但**只有存在当前会话时才有**；
		* 2. 全局模型目录（`modelDirectories.catalog`）——设置页常常在"还没开会话"时被打开，
		*    这时只能用它（它是一次 host RPC，不依赖会话）。
		*/
		function useModelCatalog(ctx) {
			const [groups, setGroups] = (0, react.useState)([]);
			(0, react.useEffect)(() => {
				const directories = ctx.get?.("modelDirectories");
				if (directories === void 0 || directories === null) return void 0;
				let directory;
				try {
					const sessionId = ctx.get?.("sessions")?.list?.getSnapshot?.()?.current;
					directory = sessionId === void 0 ? void 0 : directories.directoryFor?.(sessionId);
				} catch {
					directory = void 0;
				}
				const catalog = directories.catalog;
				const read = () => {
					const fromDirectory = directory?.store?.getSnapshot?.();
					const fromCatalog = catalog?.store?.getSnapshot?.();
					const directoryGroups = Array.isArray(fromDirectory?.groups) ? fromDirectory.groups : [];
					const catalogGroups = Array.isArray(fromCatalog?.value?.groups) ? fromCatalog.value.groups : [];
					setGroups(directoryGroups.length > 0 ? directoryGroups : catalogGroups);
				};
				const stops = [];
				for (const store of [directory?.store, catalog?.store]) {
					if (typeof store?.subscribe !== "function") continue;
					const stop = store.subscribe(read);
					if (typeof stop === "function") stops.push(stop);
				}
				try {
					catalog?.load?.().catch?.(() => void 0);
				} catch {}
				read();
				return () => {
					for (const stop of stops) stop();
				};
			}, [ctx]);
			return {
				groups,
				ready: groups.length > 0
			};
		}
		/** 一个模型座位选择器（模型 + 推理等级）。 */
		function ModelSeatField(props) {
			const { label, hint, copy, seat, groups, catalogsReady, onChange, emptyLabel } = props;
			const flat = (0, react.useMemo)(() => groups.flatMap((group) => (group.models ?? []).map((model) => ({
				key: group.id + "/" + model.id,
				provider: group.id,
				providerLabel: group.name ?? group.label ?? group.id,
				model
			}))), [groups]);
			const current = seat === null ? "" : seat.provider + "/" + seat.model;
			const efforts = (0, react.useMemo)(() => {
				if (seat === null) return [];
				return flat.find((item) => item.provider === seat.provider && item.model.id === seat.model)?.model.reasoning?.efforts ?? [];
			}, [flat, seat]);
			const pickModel = (value) => {
				if (value === "") {
					onChange(null);
					return;
				}
				const found = flat.find((item) => item.key === value);
				if (found === void 0) return;
				const defaultEffort = found.model.reasoning?.defaultEffort;
				onChange({
					provider: found.provider,
					model: found.model.id,
					...defaultEffort === void 0 ? {} : { reasoningEffort: defaultEffort }
				});
			};
			const rows = [];
			rows.push((0, react.createElement)("span", { className: "dst-set-label" }, label), catalogsReady ? (0, react.createElement)("select", {
				className: "dst-set-input",
				"aria-label": label,
				value: current,
				onChange: (event) => pickModel(String(event.target.value))
			}, [(0, react.createElement)("option", {
				key: "",
				value: ""
			}, emptyLabel ?? copy.followSession), ...flat.map((item) => (0, react.createElement)("option", {
				key: item.key,
				value: item.key
			}, item.providerLabel + " · " + (item.model.name ?? item.model.id)))]) : (0, react.createElement)("div", { className: "dst-set-row" }, (0, react.createElement)("input", {
				className: "dst-set-input",
				placeholder: copy.provider,
				"aria-label": label + " · " + copy.provider,
				value: seat?.provider ?? "",
				onChange: (event) => onChange({
					provider: String(event.target.value),
					model: seat?.model ?? ""
				})
			}), (0, react.createElement)("input", {
				className: "dst-set-input",
				placeholder: copy.model,
				"aria-label": label + " · " + copy.model,
				value: seat?.model ?? "",
				onChange: (event) => onChange({
					provider: seat?.provider ?? "",
					model: String(event.target.value)
				})
			})));
			if (catalogsReady && seat !== null && efforts.length > 0) rows.push((0, react.createElement)("div", { className: "dst-set-row" }, (0, react.createElement)("span", { className: "dst-set-sub" }, copy.effortLabel), (0, react.createElement)("select", {
				className: "dst-set-input",
				"aria-label": label + " · " + copy.effortLabel,
				value: seat.reasoningEffort ?? "",
				onChange: (event) => {
					const effort = String(event.target.value);
					onChange({
						provider: seat.provider,
						model: seat.model,
						...effort === "" ? {} : { reasoningEffort: effort }
					});
				}
			}, [(0, react.createElement)("option", {
				key: "",
				value: ""
			}, copy.effortDefault), ...efforts.map((effort) => (0, react.createElement)("option", {
				key: effort.id,
				value: effort.id
			}, effort.name ?? effort.id))])));
			rows.push((0, react.createElement)("span", { className: "dst-set-hint" }, catalogsReady ? hint : copy.manualHint));
			return (0, react.createElement)("div", { className: "dst-set-field" }, ...rows);
		}
		/**
		* 「划词工具」设置页。
		* @param props.ctx - 客户端 Cordis 上下文。
		*/
		// 折叠或切换设置页时提交最后一笔编辑，重新打开时等已有写入结束。
		let advancedWrites = Promise.resolve();
		function SettingsSection(props) {
			const { ctx } = props;
			const locale = detectLocale();
			const copy = COPY[locale];
			const [settings, setSettings] = (0, react.useState)(null);
			const [status, setStatus] = (0, react.useState)("loading");
			const [error, setError] = (0, react.useState)("");
			const timer = (0, react.useRef)(null);
			const draft = react.useRef(null);
			const save = react.useCallback(() => {
				window.clearTimeout(timer.current);
				timer.current = null;
				const next = draft.current;
				advancedWrites = advancedWrites.then(async () => {
					const response = await fetch(API_PREFIX + '/settings', {
						method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(normalizeSettings(next))
					});
					if (!response.ok) throw new Error(await responseError(response));
					await response.json();
					if (draft.current !== next) return;
					setStatus('saved');
					setError('');
				}).catch(cause => {
					if (draft.current !== next) return;
					setStatus('error');
					setError(cause instanceof Error ? cause.message : String(cause));
				});
			}, []);
			const { groups, ready: catalogsReady } = useModelCatalog(ctx);
			const load = (0, react.useCallback)(() => {
				setStatus("loading");
				advancedWrites.then(() => fetch(API_PREFIX + "/settings", { cache: 'no-store' })).then((response) => response.ok ? response.json() : Promise.reject(new Error("HTTP " + response.status))).then((payload) => {
					draft.current = normalizeSettings(payload.settings);
					setSettings(draft.current);
					setStatus("ready");
					setError("");
				}).catch((cause) => {
					setStatus("error");
					setError(cause instanceof Error ? cause.message : String(cause));
				});
			}, []);
			(0, react.useEffect)(() => {
				load();
				return () => {
					if (timer.current !== null) save();
				};
			}, [load, save]);
			/** 改一项 → 立刻本地生效 + 防抖落盘。 */
			const update = (0, react.useCallback)((patch) => {
				if (!draft.current) return;
				draft.current = { ...draft.current, ...patch };
				setSettings(draft.current);
				setStatus('saving');
				window.clearTimeout(timer.current);
				timer.current = window.setTimeout(save, 220);
			}, [save]);
			const statusText = status === "saving" ? copy.saving : status === "saved" ? copy.saved : status === "error" ? copy.failed : copy.autoSave;
			const saveIndicator = react.createElement("span", {
				className: "dst-set-save",
				"data-state": status,
				role: "status",
				"aria-live": "polite"
			}, status === "saving" ? (0, react.createElement)("span", {
				className: "dst-set-spinner",
				"aria-hidden": true
			}) : (0, react.createElement)(ToolIcon, {
				name: "check",
				size: 14
			}), statusText);
			if (settings === null) return (0, react.createElement)("div", { className: "dst-set-section" }, saveIndicator, (0, react.createElement)("div", { className: "dst-set-status" }, (0, react.createElement)("span", { className: status === "error" ? "dst-set-error" : "" }, status === "error" ? copy.loadFailed + "：" + error : copy.loading), status === "error" ? (0, react.createElement)("button", {
				type: "button",
				className: "dst-set-link",
				onClick: load
			}, copy.retry) : null));
			const languageField = (label, hint, value, autoLabel, key) => (0, react.createElement)("div", {
				className: "dst-set-field",
				key
			}, (0, react.createElement)("label", {
				className: "dst-set-label",
				htmlFor: "dst-" + key
			}, label), (0, react.createElement)("select", {
				id: "dst-" + key,
				className: "dst-set-input",
				value,
				onChange: (event) => update({ [key]: String(event.target.value) })
			}, languageOptions(autoLabel).map((option) => (0, react.createElement)("option", {
				key: option.id,
				value: option.id
			}, option.label))), (0, react.createElement)("span", { className: "dst-set-hint" }, hint));
			/** 一个普通下拉（「翻译通道」这类枚举选项）。 */
			const selectField = (label, hint, value, options, key) => (0, react.createElement)("div", {
				className: "dst-set-field",
				key
			}, (0, react.createElement)("label", {
				className: "dst-set-label",
				htmlFor: "dst-" + key
			}, label), (0, react.createElement)("select", {
				id: "dst-" + key,
				className: "dst-set-input",
				value,
				onChange: (event) => update({ [key]: String(event.target.value) })
			}, options.map((option) => (0, react.createElement)("option", {
				key: option.id,
				value: option.id
			}, option.label))), (0, react.createElement)("span", { className: "dst-set-hint" }, hint));
			const rulesField = (key, label, hint, value, fallback) => (0, react.createElement)("details", {
				className: "dst-set-rule",
				key
			}, (0, react.createElement)("summary", { className: "dst-set-rule-summary" }, (0, react.createElement)(ToolIcon, {
				name: key === "explainRules" ? "sparkle" : key === "summarizeRules" ? "list" : "language",
				size: 18
			}), (0, react.createElement)("span", { className: "dst-set-rule-name" }, label), (0, react.createElement)("span", {
				className: "dst-set-rule-badge",
				"data-custom": value !== fallback
			}, value === fallback ? copy.defaultRules : copy.customRules), (0, react.createElement)("span", { className: "dst-set-rule-chevron" }, (0, react.createElement)(ToolIcon, {
				name: "chevron",
				size: 16
			}))), (0, react.createElement)("div", { className: "dst-set-rule-body" }, (0, react.createElement)("textarea", {
				className: "dst-set-textarea",
				"aria-label": label,
				rows: 6,
				spellCheck: false,
				value,
				onChange: (event) => update({ [key]: String(event.target.value) })
			}), (0, react.createElement)("div", { className: "dst-set-labelrow" }, (0, react.createElement)("span", { className: "dst-set-hint" }, hint), (0, react.createElement)("button", {
				type: "button",
				className: "dst-set-link",
				disabled: value === fallback,
				onClick: () => update({ [key]: fallback })
			}, copy.restore))));
			/** 一条滑块（语速 / 音量）：左边是标签与当前值，下面是轨道。 */
			const sliderField = (key, label, hint, min, max, lowLabel, highLabel) => (0, react.createElement)("div", {
				className: "dst-set-field",
				key
			}, (0, react.createElement)("div", { className: "dst-set-slider-head" }, (0, react.createElement)("label", {
				className: "dst-set-label",
				htmlFor: "dst-" + key
			}, label), (0, react.createElement)("span", { className: "dst-set-slider-value" }, String(settings[key]))), (0, react.createElement)("input", {
				id: "dst-" + key,
				className: "dst-set-range",
				type: "range",
				min,
				max,
				step: 1,
				value: settings[key],
				onChange: (event) => update({ [key]: Number(event.target.value) })
			}), (0, react.createElement)("div", {
				className: "dst-set-range-ends",
				"aria-hidden": true
			}, (0, react.createElement)("span", null, lowLabel), (0, react.createElement)("span", null, highLabel)), (0, react.createElement)("span", { className: "dst-set-hint" }, hint));
			/** 一个开关行（复选框）：用于「跨 provider 兜底」这类二元选项。 */
			const switchField = (label, hint, value, onChange) => (0, react.createElement)("div", {
				className: "dst-set-field"
			}, (0, react.createElement)("label", {
				className: "dst-set-label",
				style: {
					display: "flex",
					alignItems: "center",
					gap: 8,
					cursor: "pointer"
				}
			}, (0, react.createElement)("input", {
				type: "checkbox",
				checked: value === true,
				style: {
					width: 15,
					height: 15,
					margin: 0,
					accentColor: "var(--dst-accent)"
				},
				onChange: (event) => onChange(event.target.checked)
			}), (0, react.createElement)("span", null, label)), (0, react.createElement)("span", { className: "dst-set-hint" }, hint));
			/** 一段编号设置区（01 / 02 / 03 / 04），替代旧版的图标卡片。 */
			const block = (index, title, description, content) => (0, react.createElement)("section", {
				className: "dst-set-block",
				"aria-label": title
			}, (0, react.createElement)("div", { className: "dst-set-block-head" }, (0, react.createElement)("span", {
				className: "dst-set-block-index",
				"aria-hidden": true
			}, index), (0, react.createElement)("div", null, (0, react.createElement)("h3", { className: "dst-set-block-title" }, title), (0, react.createElement)("p", { className: "dst-set-hint" }, description))), content);
			return (0, react.createElement)("div", { className: "dst-set-section" }, saveIndicator, status === "error" ? (0, react.createElement)("div", {
				className: "dst-set-error-banner",
				role: "alert"
			}, copy.failed + "：" + error, (0, react.createElement)("button", {
				type: "button",
				className: "dst-set-link",
				onClick: () => update({})
			}, copy.retry)) : null, block("01", copy.languageTitle, copy.languageDescription, (0, react.createElement)("div", { className: "dst-set-grid" }, languageField(copy.targetLabel, copy.targetHint, settings.targetLanguage, copy.auto, "targetLanguage"), languageField(copy.fallbackLabel, copy.fallbackHint, settings.fallbackLanguage, copy.autoMirror, "fallbackLanguage"), selectField(copy.mtLabel, copy.mtHint, settings.translateEngine, [{
				id: "bing",
				label: copy.mtBing
			}, {
				id: "google",
				label: copy.mtGoogle
			}, {
				id: "llm",
				label: copy.mtLlm
			}], "translateEngine"))), block("02", copy.modelTitle, copy.modelDescription, (0, react.createElement)("div", { className: "dst-set-grid" }, (0, react.createElement)(ModelSeatField, {
				label: copy.translateModelLabel,
				hint: copy.modelHint,
				copy,
				seat: settings.translateModel,
				groups,
				catalogsReady,
				onChange: (seat) => update({ translateModel: seat })
			}), (0, react.createElement)(ModelSeatField, {
				label: copy.explainModelLabel,
				hint: copy.modelHint,
				copy,
				seat: settings.explainModel,
				groups,
				catalogsReady,
				onChange: (seat) => update({ explainModel: seat })
			}), (0, react.createElement)(ModelSeatField, {
				label: copy.summarizeModelLabel,
				hint: copy.modelHint,
				copy,
				seat: settings.summarizeModel,
				groups,
				catalogsReady,
				onChange: (seat) => update({ summarizeModel: seat })
			}), switchField(copy.fallbackTitle, copy.providerFallbackHint, settings.crossProviderFallback, (on) => update({ crossProviderFallback: on })), (0, react.createElement)(ModelSeatField, {
				label: copy.fallbackModelLabel,
				hint: copy.fallbackModelHint,
				copy,
				emptyLabel: copy.fallbackModelEmpty,
				seat: settings.fallbackModel,
				groups,
				catalogsReady,
				onChange: (seat) => update({ fallbackModel: seat })
			}))), block("03", copy.rulesTitle, copy.rulesDescription, (0, react.createElement)("div", { className: "dst-set-rules" }, rulesField("explainRules", copy.explainShort, copy.explainRulesHint, settings.explainRules, DEFAULT_EXPLAIN_RULES), rulesField("summarizeRules", copy.summarizeShort, copy.summarizeRulesHint, settings.summarizeRules, DEFAULT_SUMMARIZE_RULES), rulesField("translateRules", copy.translateShort, copy.translateRulesHint, settings.translateRules, DEFAULT_TRANSLATE_RULES))), block("04", copy.styleBlockTitle, copy.styleBlockDescription, (0, react.createElement)("div", {
				className: "dst-set-grid"
			}, selectField(copy.styleLabel, copy.styleHint, settings.answerStyle, [
				{ id: "concise", label: copy.styleConcise },
				{ id: "standard", label: copy.styleStandard },
				{ id: "detailed", label: copy.styleDetailed }
			], "answerStyle"), (0, react.createElement)("div", {
				className: "dst-set-field",
				key: "customPersona"
			}, (0, react.createElement)("label", {
				className: "dst-set-label",
				htmlFor: "dst-customPersona"
			}, copy.personaLabel), (0, react.createElement)("textarea", {
				id: "dst-customPersona",
				className: "dst-set-textarea",
				rows: 3,
				spellCheck: false,
				placeholder: copy.personaPlaceholder,
				value: settings.customPersona,
				onChange: (event) => update({ customPersona: String(event.target.value) })
			}), (0, react.createElement)("span", { className: "dst-set-hint" }, copy.personaHint)))), block("05", copy.askBlockTitle, copy.askBlockDescription, (0, react.createElement)("div", {
				className: "dst-set-grid"
			}, switchField(copy.askContextTitle, copy.askContextHint, settings.askIncludeContext, (on) => update({ askIncludeContext: on })))), (0, react.createElement)("div", {
				className: "dst-preview",
				"aria-hidden": true
			}, (0, react.createElement)("span", { className: "dst-preview-title" }, copy.previewLabel), (0, react.createElement)("p", { className: "dst-preview-quote" }, copy.previewSrc), (0, react.createElement)("p", { className: "dst-preview-answer" }, copy.previewOut), (0, react.createElement)("span", { className: "dst-preview-note" }, copy.previewNote)));
		}
		//#endregion
		//#region src/client/styles.ts
		/** 插件样式：局部令牌、轻量卡片与浮层，深浅色跟随宿主。 */

		const CSS = `
/* 局部变量不污染宿主；所有表单控件显式继承字体与主题。 */
.dst-root, .dst-set-section {
  --dst-text: var(--dsw-alias-label-primary, #202735);
  --dst-muted: var(--dsw-alias-label-secondary, #677183);
  --dst-subtle: var(--dsw-alias-label-tertiary, #788395);
  --dst-surface: var(--dsw-alias-bg-overlay, Canvas);
  --dst-card-solid: var(--dst-surface);
  --dst-soft: var(--dsw-alias-bg-layer-1, #f6f8fb);
  --dst-border: var(--dsw-alias-border-l1, #e5e9f0);
  --dst-accent: var(--dsw-alias-brand-primary, Highlight);
  --dst-tint: color-mix(in srgb, var(--dst-accent) 9%, var(--dst-surface));
  --dst-hover: var(--dsw-alias-interactive-bg-hover, rgba(111, 91, 216, .07));
  --dst-hairline: color-mix(in srgb, var(--dst-text) 9%, transparent);
  color: var(--dst-text);
  font-size: 14px;
  font-family: inherit;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
.dst-root *, .dst-set-section * { box-sizing: border-box; }
.dst-root { color-scheme: light dark; pointer-events: none; }
.dst-root[data-theme="light"] { color-scheme: light; }
.dst-root[data-theme="dark"] { color-scheme: dark; }
.dst-root[data-theme] {
  --dst-text: light-dark(#22252a, #f0f1f3);
  --dst-surface: light-dark(#fff, #23252a);
  --dst-muted: color-mix(in srgb, var(--dst-text) 74%, var(--dst-surface));
  --dst-subtle: color-mix(in srgb, var(--dst-text) 66%, var(--dst-surface));
  --dst-border: color-mix(in srgb, var(--dst-text) 14%, var(--dst-surface));
  --dst-soft: color-mix(in srgb, var(--dst-text) 5%, var(--dst-surface));
  --dst-hover: var(--dst-tint);
}
.dst-root[data-style="claude"] {
  --dst-accent: light-dark(#a54626, #ef9b77);
  --dst-text: light-dark(#332f29, #f3eee5);
  --dst-surface: light-dark(#faf9f5, #2b2926);
}
.dst-root[data-style="claude"] .dst-card-title { font-family: Georgia, "Songti SC", serif; font-size: 16px; }
.dst-root[data-style="codex"] { --dst-accent: var(--dst-text); }
.dst-root[data-style="codex"] :is(.dst-float, .dst-card) { border-radius: 8px; }
.dst-root[data-style="codex"] .dst-float-btn { border-radius: 5px; }
.dst-root[data-style="dsh"] .dst-float { border-radius: 18px; }
.dst-root[data-style="dsh"] .dst-float-btn { border-radius: 14px; }
.dst-root :is(.dst-float, .dst-card, .dst-card-pill) { pointer-events: auto; }
.dst-root .dst-card-send { color: var(--dst-surface); }
.dst-root .dst-float { width: max-content; max-width: calc(100vw - 16px); user-select: none; }
.dst-root .dst-float-btn { max-width: 100%; font-size: 13px; line-height: 1.35; font-weight: 500; }
.dst-action-row { display: flex; flex-wrap: wrap; min-width: 0; gap: 2px; max-height: min(126px, calc(100vh - 26px)); overflow: auto; overscroll-behavior: contain; }
.dst-action-label { max-width: 10em; overflow: hidden; text-overflow: ellipsis; }
.dst-root .dst-more-toggle { justify-content: center; width: 30px; padding: 0; flex: none; }
.dst-more-toggle[aria-expanded="true"] { background: var(--dst-tint); }
.dst-more-panel { position: absolute; width: max-content; max-width: min(260px, calc(100vw - 16px)); overflow: auto; overscroll-behavior: contain; padding: 5px; border: 1px solid var(--dst-border); border-radius: 12px; background: var(--dst-surface); box-shadow: 0 6px 22px var(--dst-hairline); }
.dst-root .dst-more-panel button { width: 100%; height: auto; min-height: 34px; white-space: normal; text-align: start; padding: 6px 10px; gap: 8px; }
.dst-exclude-hint { padding: 8px 10px; font-size: 13px; line-height: 1.55; border-bottom: 1px solid var(--dst-border); }
.dst-root .dst-float button:focus-visible { outline-offset: -2px; }
.dst-root button, .dst-set-section button { font: inherit; cursor: pointer; }
.dst-root svg, .dst-set-section svg { display: block; flex-shrink: 0; }
.dst-root button:focus-visible, .dst-set-section :is(button, select, input, textarea, summary):focus-visible {
  outline: 2px solid var(--dst-accent);
  outline-offset: 3px;
}
.dst-root button:disabled, .dst-set-section button:disabled { opacity: .4; cursor: default; }

		.dst-set-section { container-type: inline-size; width: 100%; min-width: 0; padding-top: 12px; }
.dst-set-section .dst-set-hint { display: block; margin: 0; color: var(--dst-muted); font-size: 12px; line-height: 1.75; overflow-wrap: anywhere; }
.dst-set-section .dst-set-intro { margin-top: 6px; font-size: 13px; max-width: 48em; }
.dst-set-save { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; padding: 5px 11px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--dst-accent) 18%, transparent); background: color-mix(in srgb, var(--dst-surface) 70%, transparent); color: var(--dst-muted); font-size: 11px; white-space: nowrap; }
.dst-set-save[data-state="saving"] { color: var(--dst-accent); }
.dst-set-save[data-state="saved"] { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, currentColor 26%, transparent); }
.dst-set-save[data-state="error"], .dst-set-error { color: var(--dsw-alias-state-error-primary); }
.dst-set-save[data-state="error"] { border-color: color-mix(in srgb, currentColor 30%, transparent); }
.dst-set-save[data-state="error"] svg { display: none; }
.dst-set-spinner { width: 11px; height: 11px; border: 1.5px solid var(--dst-border); border-top-color: var(--dst-accent); border-radius: 50%; animation: dst-spin .8s linear infinite; }

.dst-set-block { padding-bottom: 24px; border-top: 1px solid var(--dst-hairline); }
.dst-set-block-head { display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: 13px; align-items: start; margin: 20px 0 16px; }
.dst-set-block-index { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 10px; background: var(--dst-tint); color: var(--dst-accent); font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: .3px; }
.dst-set-section .dst-set-block-title { margin: 1px 0 3px; font-size: 15px; line-height: 1.45; font-weight: 650; color: var(--dst-text); }
.dst-preview { margin-top: 26px; padding: 16px 18px; border: 1px dashed color-mix(in srgb, var(--dst-accent) 28%, transparent); border-radius: 14px; background: color-mix(in srgb, var(--dst-accent) 4%, transparent); }
.dst-preview-title { display: block; margin-bottom: 12px; color: var(--dst-accent); font-size: 10px; font-weight: 650; letter-spacing: .6px; text-transform: uppercase; }
.dst-preview-quote { margin: 0 0 12px; padding-left: 12px; border-left: 2px solid color-mix(in srgb, var(--dst-accent) 38%, transparent); color: var(--dst-muted); font-size: 12px; line-height: 1.7; }
.dst-preview-answer { margin: 0; color: var(--dst-text); font-size: 13px; line-height: 1.8; }
.dst-preview-note { display: block; margin-top: 10px; color: var(--dst-subtle); font-size: 10px; }
.dst-set-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px; }
.dst-set-field { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dst-set-label { display: block; font-size: 12px; font-weight: 550; color: var(--dst-text); }
.dst-set-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dst-set-sub { flex-shrink: 0; color: var(--dst-muted); font-size: 12px; }
.dst-set-input, .dst-set-textarea { width: 100%; min-width: 0; margin: 0; padding: 10px 12px; border: 1px solid var(--dst-border); border-radius: 9px; background: var(--dst-soft); color: var(--dst-text); font-family: inherit; font-size: 13px; line-height: 1.5; transition: border-color .15s, box-shadow .15s; }
.dst-set-input { min-height: 40px; }
select.dst-set-input { padding-right: 30px; appearance: none; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'%3E%3Cpath d='m5 6 3 3 3-3' fill='none' stroke='%23788395' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 10px center; cursor: pointer; text-overflow: ellipsis; }
.dst-set-input option { background: var(--dst-surface); color: var(--dst-text); }
.dst-set-input:hover, .dst-set-textarea:hover { border-color: color-mix(in srgb, var(--dst-accent) 30%, var(--dst-border)); }
.dst-set-input:focus, .dst-set-textarea:focus { border-color: var(--dst-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dst-accent) 10%, transparent); }
.dst-set-input::placeholder { color: var(--dst-subtle); }
.dst-set-rules { display: grid; gap: 10px; }
.dst-set-rule { border: 1px solid var(--dst-border); border-radius: 12px; background: color-mix(in srgb, var(--dst-soft) 55%, var(--dst-surface)); overflow: hidden; transition: border-color .15s, background .15s; }
.dst-set-rule[open] { border-color: color-mix(in srgb, var(--dst-accent) 30%, var(--dst-border)); background: var(--dst-surface); }
.dst-set-rule-summary { display: flex; align-items: center; gap: 10px; padding: 13px 15px; list-style: none; cursor: pointer; color: var(--dst-muted); transition: background .15s; }
.dst-set-rule-summary::-webkit-details-marker { display: none; }
.dst-set-rule-summary:hover { background: var(--dst-hover); }
.dst-set-rule-summary:focus-visible { outline-offset: -3px !important; }
.dst-set-rule-name { flex: 1; font-size: 13px; font-weight: 550; color: var(--dst-text); }
.dst-set-rule-badge { font-size: 10px; padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; background: color-mix(in srgb, var(--dst-text) 7%, transparent); color: var(--dst-muted); }
.dst-set-rule-badge[data-custom="true"] { background: color-mix(in srgb, var(--dst-accent) 12%, transparent); border-color: color-mix(in srgb, var(--dst-accent) 26%, transparent); color: var(--dst-accent); }
.dst-set-rule-chevron { transition: transform .16s; }
.dst-set-rule[open] .dst-set-rule-chevron { transform: rotate(180deg); }
.dst-set-rule-body { padding: 0 15px 15px; }
.dst-set-textarea { display: block; resize: vertical; min-height: 140px; line-height: 1.8; }
.dst-set-labelrow { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 9px; flex-wrap: wrap; }
.dst-set-slider-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.dst-set-slider-value { flex-shrink: 0; padding: 1px 8px; border-radius: 6px; background: var(--dst-tint); color: var(--dst-accent); font-size: 11px; font-weight: 650; font-variant-numeric: tabular-nums; }
.dst-set-range { width: 100%; height: 22px; margin: 0; appearance: none; background: transparent; cursor: pointer; }
.dst-set-range::-webkit-slider-runnable-track { height: 4px; border-radius: 999px; background: color-mix(in srgb, var(--dst-accent) 20%, var(--dst-border)); }
.dst-set-range::-webkit-slider-thumb { appearance: none; width: 15px; height: 15px; margin-top: -5.5px; border-radius: 50%; border: 2px solid var(--dst-surface); background: var(--dst-accent); box-shadow: 0 1px 4px #101b3233; }
.dst-set-range::-moz-range-track { height: 4px; border-radius: 999px; background: color-mix(in srgb, var(--dst-accent) 20%, var(--dst-border)); }
.dst-set-range::-moz-range-thumb { width: 15px; height: 15px; border: 2px solid var(--dst-surface); border-radius: 50%; background: var(--dst-accent); }
.dst-set-range:focus-visible { outline: 2px solid color-mix(in srgb, var(--dst-accent) 45%, transparent); outline-offset: 3px; }
.dst-set-range-ends { display: flex; justify-content: space-between; margin-top: -4px; color: var(--dst-subtle); font-size: 10px; }
.dst-set-section .dst-set-link { display: inline-flex; align-items: center; flex-shrink: 0; min-height: 28px; padding: 2px 6px; border: none; border-radius: 5px; background: transparent; color: var(--dst-accent); font-size: 12px; }
.dst-set-link:hover:not(:disabled) { background: var(--dst-tint); }
.dst-set-status, .dst-set-error-banner { display: flex; align-items: center; gap: 12px; padding: 16px; border-radius: 10px; background: var(--dst-soft); font-size: 13px; overflow-wrap: anywhere; }
.dst-set-error-banner { color: var(--dsw-alias-state-error-primary); border: 1px solid color-mix(in srgb, currentColor 25%, transparent); }

/* 划词菜单：一次品牌标记，两个紧凑操作。 */
.dst-menu { position: fixed; z-index: 2400; display: flex; flex-direction: column; padding: 6px; background: var(--dst-surface); border: 1px solid var(--dst-border); border-radius: 14px; box-shadow: 0 12px 36px #101b3224, 0 2px 6px #101b320a; animation: dst-fade-in .14s ease-out; }
.dst-menu-caption { display: flex; align-items: center; justify-content: space-between; height: 26px; padding: 0 9px; color: var(--dst-subtle); font-size: 10px; letter-spacing: .2px; }
.dst-menu-caption span:last-child { font-size: 9px; border: 1px solid var(--dst-border); border-radius: 4px; padding: 0 4px; line-height: 15px; }
.dst-menu-item { display: flex; align-items: center; gap: 10px; width: 100%; height: 40px; padding: 8px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--dst-text); text-align: left; }
.dst-menu-item:hover { background: var(--dst-tint); color: var(--dst-accent); }
.dst-menu-item-icon { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 26px; height: 26px; border-radius: 7px; color: var(--dst-accent); background: var(--dst-tint); }
.dst-menu-item-label { flex: 1; min-width: 0; white-space: nowrap; font-size: 13px; font-weight: 500; }
.dst-menu-arrow { color: var(--dst-subtle); opacity: 0; transition: opacity .15s; }
.dst-menu-item:hover .dst-menu-arrow, .dst-menu-item:focus-visible .dst-menu-arrow { opacity: 1; }

/* 回答浮层：紧凑标题栏、引用原文、独立阅读区。 */
.dst-panel { position: fixed; z-index: 2390; display: flex; flex-direction: column; min-width: 280px; min-height: 180px; background: var(--dst-surface); border: 1px solid var(--dst-border); border-radius: 16px; box-shadow: 0 20px 60px #101b3229, 0 3px 12px #101b320d; animation: dst-fade-in .16s ease-out; }
.dst-panel-header { display: flex; align-items: center; gap: 10px; flex-shrink: 0; min-height: 56px; padding: 10px 12px 10px 16px; border-bottom: 1px solid var(--dst-border); cursor: grab; touch-action: none; user-select: none; }
.dst-panel-header:active { cursor: grabbing; }
.dst-panel-title { min-width: 0; font-size: 14px; font-weight: 600; }
.dst-panel-brand { margin-left: 4px; color: var(--dst-subtle); font-size: 10px; font-weight: 400; }
.dst-panel-actions { display: flex; align-items: center; gap: 3px; margin-left: auto; }
.dst-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--dst-muted); }
.dst-icon-btn:hover:not(:disabled) { background: var(--dst-hover); color: var(--dst-text); }
.dst-panel-body { flex: 1; min-height: 0; padding: 16px 18px; overflow: auto; scrollbar-width: thin; overflow-wrap: anywhere; }
.dst-source { margin-bottom: 18px; padding: 10px 12px; border-left: 2px solid color-mix(in srgb, var(--dst-accent) 45%, transparent); border-radius: 0 8px 8px 0; background: var(--dst-soft); color: var(--dst-muted); font-size: 12px; line-height: 1.7; }
.dst-source-label { display: block; color: var(--dst-subtle); font-size: 10px; font-weight: 500; margin-bottom: 4px; }
.dst-source-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.dst-source[data-expanded="false"] .dst-source-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.dst-source-toggle, .dst-link { border: 0; background: transparent; color: var(--dst-accent); padding: 3px 0; font-size: 12px !important; }
.dst-source-toggle:hover, .dst-link:hover { text-decoration: underline; }
.dst-answer { font-size: 14px; line-height: 1.85; }
.dst-answer > :first-child, .dst-answer p:first-child { margin-top: 0; }
.dst-answer > :last-child, .dst-answer p:last-child { margin-bottom: 0; }
.dst-answer pre { max-width: 100%; overflow: auto; }
.dst-plain { margin: 0; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }

		.dst-md { font-size: 13px; line-height: 1.75; color: var(--dst-text); overflow-wrap: anywhere; }
		.dst-md > :first-child { margin-top: 0; }
		.dst-md > :last-child { margin-bottom: 0; }
		.dst-md-p { margin: 0 0 8px; }
		.dst-md-h { margin: 14px 0 6px; font-weight: 600; line-height: 1.45; color: var(--dst-text); }
		.dst-md-h1 { font-size: 16px; }
		.dst-md-h2 { font-size: 15px; }
		.dst-md-h3 { font-size: 14px; }
		.dst-md-h4 { font-size: 13px; }
		.dst-md-list { margin: 4px 0 8px; padding-left: 20px; }
		.dst-md-list li { margin: 2px 0; }
		.dst-md-code { margin: 8px 0; padding: 10px 12px; border-radius: 8px; background: var(--dst-soft); color: var(--dst-text); font-size: 12px; line-height: 1.6; overflow: auto; white-space: pre; }
		.dst-md-code code { font-family: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace; }
		.dst-md-inline-code, .dst-md-inline-math { padding: 1px 4px; border-radius: 4px; background: var(--dst-soft); font-family: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace; font-size: 12px; }
		.dst-md-quote { margin: 8px 0; padding: 2px 0 2px 10px; border-left: 3px solid var(--dst-border); color: var(--dst-muted); }
		.dst-md-hr { margin: 12px 0; border: 0; border-top: 1px solid var(--dst-border); }
		.dst-md-tablewrap { overflow: auto; margin: 8px 0; }
		.dst-md-table { border-collapse: collapse; font-size: 12px; }
		.dst-md-table th, .dst-md-table td { border: 1px solid var(--dst-border); padding: 4px 8px; text-align: left; vertical-align: top; }
		.dst-md-table th { background: var(--dst-soft); font-weight: 600; }
		.dst-md-link { color: var(--dst-accent); text-decoration: underline; text-underline-offset: 2px; }

.dst-empty { color: var(--dst-subtle); font-size: 13px; }
.dst-caret { display: inline-block; width: 6px; height: 16px; border-radius: 3px; background: var(--dst-accent); animation: dst-pulse 1.2s ease-in-out infinite; }
.dst-panel-foot { display: flex; align-items: center; gap: 7px; flex-shrink: 0; min-height: 38px; padding: 8px 16px; border-top: 1px solid var(--dst-border); color: var(--dst-muted); font-size: 11px; line-height: 1.5; }
.dst-panel-foot .dst-error { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.dst-result:disabled {
			opacity: .45;
			cursor: default;
		}

.dst-foot-spacer { flex: 1; }
.dst-dot { flex-shrink: 0; width: 5px; height: 5px; border-radius: 50%; background: #32a478; }
.dst-dot[data-state="running"] { background: var(--dst-accent); animation: dst-pulse 1.2s ease-in-out infinite; }
.dst-dot[data-state="error"] { background: #db5454; }
.dst-error { color: #db5454; }
@container (max-width: 520px) {
  .dst-set-grid { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  .dst-hero { padding: 18px 16px 15px; border-radius: 15px; }
  .dst-hero-steps { gap: 4px; }
  .dst-hero-step { padding: 2px 9px; font-size: 10px; }
  .dst-set-block-head { grid-template-columns: 28px minmax(0, 1fr); gap: 11px; }
  .dst-set-block-index { width: 28px; height: 28px; border-radius: 9px; }
}
@container (max-width: 360px) {
  .dst-hero-top { gap: 10px; }
  .dst-set-section .dst-set-title { font-size: 20px; }
  .dst-set-section .dst-set-intro { display: none; }
}
@keyframes dst-fade-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
@keyframes dst-pulse { 50% { opacity: .35; } }
@keyframes dst-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .dst-root *, .dst-set-section * { animation: none !important; transition: none !important; }
}
		/* 独立窗口由系统负责定位、拖动、缩放和最小化。 */
		.dst-root.dst-native { font-family: system-ui, "Segoe UI", "Microsoft YaHei UI", sans-serif; }
		.dst-native[data-style="dsh"] { --dst-accent: var(--dsw-alias-brand-primary, light-dark(#3966db, #8faeff)); }
		.dst-native .dst-card { inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; box-shadow: none; }
		.dst-native .dst-card-head { -webkit-app-region: drag; min-height: 42px; }
		.dst-native .dst-card-actions, .dst-native button { -webkit-app-region: no-drag; }
		.dst-card-actions { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
		.dst-card-head, .dst-toolbar-grip { cursor: grab; user-select: none; touch-action: none; }
		.dst-toolbar-grip { display: grid; place-items: center; flex: none; align-self: stretch; min-width: 24px; color: var(--dst-muted); border-radius: 7px; }
		.dst-toolbar-grip:hover { color: var(--dst-accent); background: var(--dst-tint); }
		.dst-card-head:active, .dst-toolbar-grip:active { cursor: grabbing; }
		.dst-card-quote { margin: 8px 16px 0; padding: 6px 10px 8px; border-left: 2px solid var(--dst-accent); background: var(--dst-soft); border-radius: 8px; font-size: 12px; line-height: 1.55; color: var(--dst-muted); cursor: pointer; overflow-wrap: anywhere; max-height: 25vh; overflow: auto; }
		.dst-card-actions .dst-icon-btn[aria-pressed=true] { background: var(--dst-tint); color: var(--dst-accent); }
		.dst-card-quote-label { display: block; margin-bottom: 2px; font-size: 10.5px; color: var(--dst-subtle); }
		.dst-card-quote-clamped .dst-card-quote-text { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
		.dst-card.dst-card-collapsed { min-height: 0; }
		.dst-card.dst-card-collapsed .dst-card-answer, .dst-card.dst-card-collapsed .dst-card-compose, .dst-card.dst-card-collapsed .dst-card-foot { display: none; }
		.dst-card-pill { position: fixed; z-index: 2401; right: 16px; bottom: 24px; display: inline-flex; align-items: center; gap: 8px; padding: 9px 14px; border-radius: 999px; border: 1px solid var(--dst-border); background: var(--dst-card-solid, #fff); color: var(--dst-text); box-shadow: 0 6px 24px rgba(0, 0, 0, .18); cursor: pointer; font-size: 12.5px; }
		.dst-card-pill:hover { background: var(--dst-hover); }
/* 与划词菜单打架的「朗读选中」小气泡：TTS 插件（@memef1f1y/dsh-plugin-tts）
   每次划词都会在选区旁弹一个 .dsh-tts-sel-wrap，常常和本插件的菜单叠在一起。
   这里只把那个气泡藏掉，TTS 的消息朗读/自动朗读等功能不受影响。 */
.dsh-tts-sel-wrap { display: none !important; }

		/* —— 选区浮出条（契约 §3.1/§3.2）：贴在选区下方 8px，越界翻上方 —— */
		.dst-float {
			position: fixed;
			z-index: 2410;
			display: inline-flex;
			align-items: center;
			gap: 2px;
			padding: 4px;
			border: 1px solid var(--dst-border);
			border-radius: 11px;
			background: var(--dst-card-solid, #fff);
			box-shadow: 0 8px 26px #101b3224, 0 2px 6px #101b320a;
			animation: dst-float-appear 0.12s ease-out;
		}
		@keyframes dst-float-appear { from { opacity: 0; } to { opacity: 1; } }
		.dst-float-btn {
			display: inline-flex;
			align-items: center;
			gap: 5px;
			height: 30px;
			padding: 0 9px;
			border: 0;
			border-radius: 7px;
			background: transparent;
			color: var(--dst-text);
			font-family: inherit;
			font-size: 12px;
			font-weight: 500;
			white-space: nowrap;
			cursor: pointer;
		}
		.dst-float-btn svg {
			color: var(--dst-accent);
		}
		.dst-float-btn:hover {
			background: var(--dst-tint);
			color: var(--dst-accent);
		}
		.dst-float-btn-icon {
			display: inline-flex;
			align-items: center;
		}
		.dst-float-sep {
			width: 1px;
			height: 16px;
			margin: 0 2px;
			background: var(--dst-border);
		}
		.dst-float-kbd {
			margin-left: 1px;
			padding: 0 3px;
			border: 1px solid var(--dst-border);
			border-radius: 3px;
			color: var(--dst-subtle);
			font-size: 9px;
			line-height: 13px;
		}
		/* —— 选区回答卡，答案区流式渲染 —— */
		.dst-card {
			position: fixed;
			z-index: 2400;
			display: flex;
			flex-direction: column;
			width: 380px;
			max-width: calc(100vw - 32px);
			max-height: calc(100vh - 32px);
			border: 1px solid var(--dst-border);
			border-radius: 16px;
			background: var(--dst-card-solid, #fff);
			box-shadow: 0 20px 60px #101b3229, 0 3px 12px #101b320d;
			overflow: hidden;
			animation: dst-fade-in 0.16s ease-out;
		}
		.dst-card-head {
			display: flex;
			align-items: center;
			gap: 8px;
			flex-shrink: 0;
			min-height: 38px;
			padding: 4px 8px 4px 14px;
			border-bottom: 1px solid var(--dst-border);
		}
		.dst-card-title {
			flex: 1;
			min-width: 0;
			overflow: hidden;
			color: var(--dst-text);
			font-size: 14px;
			font-weight: 600;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		.dst-card-status {
			display: flex;
			align-items: center;
			gap: 6px;
			flex-shrink: 0;
			max-width: 35%;
			overflow: hidden;
			white-space: nowrap;
			color: var(--dst-muted);
			font-size: 11px;
		}
		.dst-card-via {
			color: var(--dst-subtle);
		}
		.dst-dot {
			width: 6px;
			height: 6px;
			border-radius: 50%;
			background: var(--dst-accent);
		}
		.dst-dot[data-state="running"] {
			animation: dst-pulse 1.1s ease-in-out infinite;
		}
		.dst-dot[data-state="done"] {
			background: #3d9970;
		}
		.dst-dot[data-state="error"] {
			background: #db5454;
		}
		.dst-dot[data-state="idle"] {
			background: var(--dst-subtle);
		}
		.dst-card-answer {
			flex: 1;
			min-height: 40px;
			padding: 14px 16px;
			overflow: auto;
			scrollbar-width: thin;
			color: var(--dst-text);
			font-size: 14px;
			line-height: 1.8;
			overflow-wrap: anywhere;
		}
		.dst-card-answer > :first-child,
		.dst-card-answer .dst-md > :first-child {
			margin-top: 0;
		}
		.dst-turn + .dst-turn {
			margin-top: 14px;
			padding-top: 12px;
			border-top: 1px dashed var(--dst-border);
		}
		.dst-card-q {
			margin: 0 0 6px;
			padding-left: 9px;
			border-left: 2px solid color-mix(in srgb, var(--dst-accent) 45%, transparent);
			color: var(--dst-muted);
			font-size: 12px;
			line-height: 1.6;
		}
		.dst-card-hint {
			color: var(--dst-subtle);
			font-size: 13px;
			line-height: 1.7;
		}
		.dst-error {
			color: #db5454;
			font-size: 12px;
			line-height: 1.6;
		}
		.dst-caret {
			display: inline-block;
			width: 7px;
			height: 15px;
			margin-top: 2px;
			border-radius: 2px;
			background: var(--dst-accent);
			vertical-align: -2px;
			animation: dst-pulse 1s ease-in-out infinite;
		}
		.dst-card-compose {
			display: flex;
			align-items: flex-end;
			gap: 8px;
			flex-shrink: 0;
			padding: 10px 12px;
			border-top: 1px solid var(--dst-border);
			background: var(--dst-soft);
		}
		.dst-card-input {
			flex: 1;
			min-width: 0;
			min-height: 38px;
			max-height: 120px;
			margin: 0;
			padding: 9px 10px;
			border: 1px solid var(--dst-border);
			border-radius: 9px;
			background: var(--dst-surface);
			color: var(--dst-text);
			font-family: inherit;
			font-size: 13px;
			line-height: 1.5;
			resize: none;
		}
		.dst-card-input:focus {
			border-color: var(--dst-accent);
			outline: none;
			box-shadow: 0 0 0 3px color-mix(in srgb, var(--dst-accent) 10%, transparent);
		}
		.dst-card-send {
			flex-shrink: 0;
			height: 38px;
			padding: 0 13px;
			border: 0;
			border-radius: 9px;
			background: var(--dst-accent);
			color: #fff;
			font-family: inherit;
			font-size: 12px;
			font-weight: 600;
			cursor: pointer;
		}
		.dst-card-send:disabled {
			opacity: 0.45;
			cursor: default;
		}
		.dst-card-foot {
			display: flex;
			align-items: center;
			gap: 4px;
			flex-wrap: wrap;
			flex-shrink: 0;
			min-height: 42px;
			padding: 8px 10px;
			border-top: 1px solid var(--dst-border);
		}
		.dst-root .dst-result {
			display: inline-flex;
			align-items: center;
			gap: 4px;
			height: 26px;
			padding: 0 8px;
			border: 1px solid transparent;
			border-radius: 7px;
			background: transparent;
			color: var(--dst-muted);
			font-family: inherit;
			font-size: 11px;
			cursor: pointer;
		}
		.dst-result:hover:not(:disabled) {
			background: var(--dst-tint);
			color: var(--dst-accent);
		}
		.dst-foot-spacer {
			flex: 1;
		}
		.dst-root .dst-card-followup {
			color: var(--dst-accent);
			font-weight: 600;
		}
		.dst-toast {
			position: fixed;
			z-index: 2500;
			left: 50%;
			bottom: 28px;
			max-width: min(420px, calc(100vw - 32px));
			padding: 8px 14px;
			border-radius: 10px;
			background: color-mix(in srgb, var(--dst-text) 88%, transparent);
			color: var(--dst-surface);
			font-size: 12px;
			line-height: 1.5;
			box-shadow: 0 10px 30px #101b3233;
			transform: translateX(-50%);
			animation: dst-fade-in 0.14s ease-out;
		}

`;

		function apply(ctx) {
			ctx.effect(() => {
				const tag = document.createElement('style');
				tag.dataset.pluginCss = 'dsh-desk/selection.css';
				tag.textContent = CSS;
				document.head.appendChild(tag);
				return () => tag.remove();
			});
			const slots = ctx.get?.("slots");
			if (slots === void 0) return;
			slots.inject("shell.overlay", () => slots.register({
				name: "shell.overlay",
				id: "dsh-desk.selection",
				order: 60
			}, () => (0, react.createElement)(Overlay, { ctx })));
		}

return {apply,SettingsSection}})()
const preferences={};
(function(require,exports){
'use strict'

// CommonJS entry embedded by the combined DSH client factory.
const React = require('react')
const { createElement: h, useState, useEffect, useRef } = React
const id = 'dsh-desk'
const actions = ['explain', 'summarize', 'translate', 'ask']
const modifiers = ['Ctrl', 'Alt', 'Shift', 'Super']
const copy = {
  zh: {
    general: '常规与外观', panel: '快捷框', selectText: '划词', search: '搜索',
    noProject: '不选项目', noProjectHelp: '使用独立空目录，不绑定任何项目。保存的会话会出现在「未分组」。',
    activation: '触发方式', toolbar: '工具栏动作', connection: '实例与启动路径', editPage: '前往',
    saveAll: '保存全部更改', changedPages: '待保存',
    title: '桌面助手', keys: '全局快捷键', hotkey: '唤起快捷框', captureHotkey: '截图',
    defaults: '新会话', defaultWorkspace: '默认项目', defaultPreset: '默认预设', automatic: '自动选择', defaultsHelp: '自动选择时使用项目列表中的第一个项目和 DSH 默认预设。',
    unavailable: '当前不可用', catalogError: '无法读取项目和预设。已保存的选择不会丢失。',
    history: '历史记录', keepPanelHistory: '保留快捷框对话', keepSelectionHistory: '保留划词对话',
    historyHelp: '保留的对话可在 DSH 侧栏查看。关闭后，快捷框仍使用所选 Agent 预设，主会话仅在内存中运行。选择「继续聊天」一定会保存对话。工具、附件和记忆仍遵循 DSH 设置。',
    files: '本地文件搜索', everythingEnabled: '使用 Everything 搜索文件', everythingInstance: '实例名称', everythingPath: '程序路径（可选）',
    instanceHelp: '默认实例请留空。使用 Everything 1.5 命名实例时，填写对应的实例名。',
    pathHelp: '保存 Everything.exe 的完整路径后，可在此确认启动。测试连接不会启动程序或保存设置。',
    openPanel: '打开快捷框', openEverything: '打开已绑定的 Everything', requested: '已发送打开请求', pause: '暂停划词 15 分钟',
    test: '测试连接', testing: '正在连接…', untested: '尚未测试', connected: '已连接', testFailed: '连接失败，请确认 Everything 正在运行并检查实例名。', count: '结果数',
    keyHelp: '点击录制，或直接输入组合键。按 Esc 取消录制，清空截图快捷键可停用它。',
    invalid: '请用 Ctrl、Alt、Shift 或 Super 搭配字母、数字、Space 或 F1–F24。', duplicate: '不同功能不能使用相同的快捷键。',
    record: '录制', listening: '请按组合键…', off: '已停用', active: '已注册', actual: '当前生效',
    conflict: '无法注册，请释放占用或更换组合键。', retryKeys: '重试注册', unknown: '等待确认',
    look: '快捷框与划词外观', style: '界面风格', theme: '主题', system: '跟随系统', light: '浅色', dark: '深色', noActions: '请至少保留一个动作，或关闭划词。',
    selection: '划词助手', selectionEnabled: '启用划词工具栏', actions: '常用动作',
    triggers: '选中文字后触发（可多选）', auto: '自动弹出', triggerKey: '快捷键', ctrl: '长按 Ctrl', right: '长按右键',
    selectionHotkey: '唤起划词工具栏', holdMs: '长按时长（毫秒）', rightHelp: '长按右键不会拦截应用原生菜单。',
    noTriggers: '请至少选择一种触发方式，或关闭划词。', paused: '划词已暂停至', resume: '立即恢复', resumed: '已恢复划词',
    explain: '解释', summarize: '总结', translate: '翻译', ask: '问一问', custom: '自定义动作', add: '添加动作',
    name: '动作名称（最多 8 字）', prompt: '提示词', example: '例如，将选中的内容整理成三条要点。',
    hint: '在提示词中用 {token} 指定选中文字的位置。省略时，文字会附在末尾。', incomplete: '请填写每个动作的名称和提示词。',
    remove: '移除', filter: '应用范围', deny: '排除列表中的应用', allow: '仅在列表中的应用启用', apps: '应用进程名',
    appHelp: '每行一个进程名，也可以用逗号分隔。忽略大小写和 .exe 后缀。', empty: '当前列表为空，所有应用都将停用划词。',
    stopped: '已停止', starting: '正在启动', running: '运行中', failedState: '启动失败', native: '桌面划词', host: '主机连接', ready: '就绪', pending: '未就绪',
    advanced: '划词高级设置（独立自动保存）', save: '保存更改', reset: '撤销更改', dirty: '有未保存的更改', saved: '已保存', loading: '正在读取…',
    busy: '正在应用…', retry: '重试', failed: '无法确认桌面助手状态，请检查连接后重试。', refresh: '刷新状态',
  },
  en: {
    general: 'General & appearance', panel: 'Quick panel', selectText: 'Selection', search: 'Search',
    noProject: 'No project', noProjectHelp: 'Use a separate empty directory without a project. Saved chats appear under Ungrouped.',
    activation: 'Triggers', toolbar: 'Toolbar actions', connection: 'Instance and executable path', editPage: 'Go to',
    saveAll: 'Save all changes', changedPages: 'Unsaved',
    title: 'Desktop assistant', keys: 'Global shortcuts', hotkey: 'Open quick panel', captureHotkey: 'Screenshot',
    defaults: 'New sessions', defaultWorkspace: 'Default project', defaultPreset: 'Default preset', automatic: 'Automatic', defaultsHelp: 'Automatic uses the first project in the list and the DSH default preset.',
    unavailable: 'Unavailable', catalogError: 'Could not load projects and presets. Saved choices are preserved.',
    history: 'History', keepPanelHistory: 'Keep quick panel chats', keepSelectionHistory: 'Keep text selection chats',
    historyHelp: 'Saved chats appear in the DSH sidebar. With history off, the quick panel still runs your agent preset but keeps the main session in memory. Continuing a chat always saves it. Tools, attachments and memory follow DSH settings.',
    files: 'Local file search', everythingEnabled: 'Search files with Everything', everythingInstance: 'Instance name', everythingPath: 'Executable path (optional)',
    instanceHelp: 'Leave blank for the default instance. For a named Everything 1.5 instance, enter its name.',
    pathHelp: 'Save the full path to Everything.exe to launch it here after confirmation. Testing does not launch it or save changes.',
    openPanel: 'Open quick panel', openEverything: 'Open linked Everything', requested: 'Open request sent', pause: 'Pause selection for 15 minutes',
    test: 'Test connection', testing: 'Connecting…', untested: 'Not tested', connected: 'Connected', testFailed: 'Connection failed. Check that Everything is running and verify the instance name.', count: 'Results',
    keyHelp: 'Record a shortcut or type it directly. Esc cancels recording. Clear the screenshot shortcut to disable it.',
    invalid: 'Combine Ctrl, Alt, Shift or Super with a letter, digit, Space or F1–F24.', duplicate: 'Choose different shortcuts for each action.',
    record: 'Record', listening: 'Press keys…', off: 'Disabled', active: 'Registered', actual: 'In use',
    conflict: 'Registration failed. Free the shortcut or choose another.', retryKeys: 'Retry registration', unknown: 'Unconfirmed',
    look: 'Panel and selection appearance', style: 'Style', theme: 'Theme', system: 'System', light: 'Light', dark: 'Dark', noActions: 'Keep at least one action or disable selection.',
    selection: 'Text selection', selectionEnabled: 'Enable selection toolbar', actions: 'Quick actions',
    triggers: 'After selection (select one or more)', auto: 'Automatic', triggerKey: 'Shortcut', ctrl: 'Hold Ctrl', right: 'Hold right button',
    selectionHotkey: 'Show selection toolbar', holdMs: 'Hold duration (ms)', rightHelp: 'Holding the right mouse button does not block the native context menu.',
    noTriggers: 'Choose a trigger or disable selection.', paused: 'Selection paused until', resume: 'Resume now', resumed: 'Selection resumed',
    explain: 'Explain', summarize: 'Summarize', translate: 'Translate', ask: 'Ask', custom: 'Custom actions', add: 'Add action',
    name: 'Action name (up to 8 characters)', prompt: 'Prompt', example: 'Summarize the selection in three bullet points.',
    hint: 'Use {token} to place the selection in your prompt. Otherwise the text is appended.', incomplete: 'Fill in the name and prompt for each action.',
    remove: 'Remove', filter: 'Application scope', deny: 'Exclude listed apps', allow: 'Only listed apps', apps: 'Process names',
    appHelp: 'Separate process names with commas or new lines. Case and the .exe suffix are ignored.', empty: 'The empty list disables selection in every app.',
    stopped: 'Stopped', starting: 'Starting', running: 'Running', failedState: 'Failed to start', native: 'Desktop selection', host: 'Host connection', ready: 'Ready', pending: 'Not ready',
    advanced: 'Advanced selection settings (auto-saved separately)', save: 'Save changes', reset: 'Discard changes', dirty: 'Unsaved changes', saved: 'Saved', loading: 'Loading…',
    busy: 'Applying…', retry: 'Retry', failed: 'Could not confirm the desktop assistant status. Check your connection and retry.', refresh: 'Refresh status',
  },
}

function shortcut(text) {
  const parts = text.trim().toUpperCase().split(/\s*\+\s*/)
  const key = parts.pop()
  const mods = modifiers.filter(m => parts.includes(m.toUpperCase()))
  if (!mods.length || mods.length !== parts.length || !/^(?:[A-Z0-9]|SPACE|F(?:[1-9]|1\d|2[0-4]))$/.test(key)) return ''
  return [...mods, key === 'SPACE' ? 'Space' : key].join('+')
}

function processes(text) {
  const names = text.split(/[,，;；\n]/).map(s => s.trim().split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase().replace(/^dsh next$/, 'dsh')).filter(Boolean)
  return [...new Set(names)]
}

function preferences(settings) {
  return { defaultWorkspace: '', defaultPreset: '', keepPanelHistory: true, keepSelectionHistory: true,
    everythingEnabled: true, everythingInstance: '', everythingPath: '', triggers: ['auto'], holdMs: 550, selectionHotkey: 'Alt+Q',
    ...settings, apps: settings.apps.join('\n') }
}

function shortcutProblem(draft, hotkey, captureHotkey, selectionHotkey) {
  if (!hotkey || (draft.captureHotkey.trim() && !captureHotkey) || !selectionHotkey) return 'invalid'
  if (hotkey === captureHotkey || (draft.triggers.includes('hotkey') && [hotkey, captureHotkey].includes(selectionHotkey))) return 'duplicate'
  if (draft.selectionEnabled && !draft.triggers.length) return 'noTriggers'
  return ''
}

function binding(draft) {
  return { everythingEnabled: draft.everythingEnabled, everythingInstance: draft.everythingInstance.trim(), everythingPath: draft.everythingPath.trim() }
}

async function deskRequest(route, controller, fallback, data) {
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const res = await fetch('/api/dsh-desk/' + route, {
      signal: controller.signal, cache: 'no-store', mode: 'same-origin',
      ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    })
    const result = await res.json().catch(() => null)
    if (!res.ok || !result || result.ok === false) throw new Error(result?.error || fallback)
    return result
  } finally { clearTimeout(timer) }
}

function catalogOptions(entries, value, t, field) {
  const options = entries.map(({ id, title, path }) => ({ id, label: [title || id, path].filter(Boolean).join(' · ') }))
  const defaults = [{ id: '', label: t('automatic') }]
  if (field === 'defaultWorkspace') defaults.push({ id: '__none__', label: t('noProject') })
  if (value && ![...defaults, ...options].some(item => item.id === value)) options.unshift({ id: value, label: `${t('unavailable')} · ${value}` })
  return [...defaults, ...options]
}

// Merge the external action into both snapshots independently, preserving unrelated draft edits.
function excludeApp(snapshot, app) {
  if (!snapshot || typeof app !== 'string') return snapshot
  const [name] = processes(app)
  if (!name) return snapshot
  const listed = processes(snapshot.apps).includes(name)
  if (snapshot.filter === 'allow') {
    if (!listed) return snapshot
    const apps = snapshot.apps.split(/[,，;；\n]/).filter(item => processes(item)[0] !== name).join('\n')
    return { ...snapshot, apps }
  }
  if (listed) return snapshot
  return { ...snapshot, apps: snapshot.apps + (snapshot.apps && !snapshot.apps.endsWith('\n') ? '\n' : '') + name }
}

const pages = {
  general: ['defaultWorkspace', 'defaultPreset', 'style', 'theme'],
  panel: ['hotkey', 'captureHotkey', 'keepPanelHistory'],
  selectText: ['selectionEnabled', 'keepSelectionHistory', 'triggers', 'selectionHotkey', 'holdMs', 'actions', 'custom', 'filter', 'apps'],
  search: ['everythingEnabled', 'everythingInstance', 'everythingPath'],
}

function changedPages(saved, draft) {
  return Object.keys(pages).filter(page => pages[page].some(field => JSON.stringify(saved[field]) !== JSON.stringify(draft[field])))
}

function Defaults({ t, draft, change }) {
  const [catalog, setCatalog] = useState(null)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    const controller = new AbortController()
    deskRequest('catalog', controller, t('catalogError')).then(result => {
      if (live) setCatalog(Array.isArray(result.workspaces) && Array.isArray(result.presets) ? result : false)
    }).catch(() => { if (live) setCatalog(false) })
    return () => { live = false; controller.abort() }
  }, [attempt])
  if (catalog === null) return row(h('span', { role: 'status' }, t('loading')), h('progress'))
  function select(field, entries) {
    return row(t(field), h('select', { 'aria-label': t(field), value: draft[field], onChange: e => change(field, e.target.value) },
      catalogOptions(entries, draft[field], t, field).map(({ id, label }) => h('option', { key: id, value: id }, label))))
  }
  return catalog ? h(React.Fragment, null, select('defaultWorkspace', catalog.workspaces), select('defaultPreset', catalog.presets), row(h('span', { className: 'dp-note' }, t(draft.defaultWorkspace === '__none__' ? 'noProjectHelp' : 'defaultsHelp'))))
    : row(h('span', { role: 'alert' }, t('catalogError')), h('button', { type: 'button', onClick: () => { setCatalog(null); retry(attempt + 1) } }, t('retry')))
}

function Connection({ t, data }) {
  const [result, setResult] = useState(null)
  const pending = useRef(null)
  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [])
  async function test() {
    const controller = pending.current = new AbortController()
    setResult('testing')
    try {
      const response = await deskRequest('everything-test', controller, t('testFailed'), data)
      if (pending.current === controller) setResult(response)
    } catch (err) {
      if (pending.current === controller) setResult({ error: err.name === 'AbortError' ? '' : err.message })
    }
  }
  const testing = result === 'testing'
  const failed = result && !testing && result.ok !== true
  const text = failed ? [...new Set([t('testFailed'), result.error].filter(Boolean))].join(' ')
    : result?.ok ? [t('connected'), result.version, Number.isFinite(result.count) && `${t('count')} ${result.count}`].filter(Boolean).join(' · ')
    : t(testing ? 'testing' : 'untested')
  return row(h('span', { role: failed ? 'alert' : 'status', className: result?.ok ? 'dp-ok' : 'dp-note' }, text),
    testing && h('progress'), h('button', { type: 'button', disabled: testing, onClick: test }, t('test')))
}

const row = (...items) => h('div', { className: 'dp-row' }, ...items)

function Recorder({ t, label, change }) {
  const [recording, setRecording] = useState(false)
  const [invalid, setInvalid] = useState(false)
  function keyDown(e) {
    if (!recording) return
    if (e.key === 'Tab') return setRecording(false)
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') return setRecording(false)
    if (e.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return
    const mods = modifiers.filter((_, i) => [e.ctrlKey, e.altKey, e.shiftKey, e.metaKey][i])
    const key = e.code.replace(/^(Key|Digit)/, '')
    const value = shortcut([...mods, key].join('+'))
    if (!value) return setInvalid(true)
    change(value)
    setRecording(false)
  }
  return h('button', { type: 'button', 'aria-pressed': recording, 'aria-label': `${t('record')} · ${label}`,
    onClick: e => { e.currentTarget.focus(); setInvalid(false); setRecording(!recording) },
    onBlur: () => setRecording(false), onKeyDown: keyDown,
  }, t(recording ? 'listening' : 'record'), recording && invalid && h('span', { role: 'alert' }, t('invalid')))
}

const css = `
.desk-prefs{--edge:var(--dsw-alias-border-l1);--muted:var(--dsw-alias-label-secondary);--accent:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.55;min-width:0;container-type:inline-size;overflow-wrap:anywhere}
.desk-prefs h3{font:inherit;font-weight:600;margin:20px 0 8px}
.desk-prefs .dp-group{border:1px solid var(--edge);border-radius:13px;padding:0 16px;background:var(--dsw-alias-bg-layer-1)}
.desk-prefs .dp-row{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;justify-content:space-between;padding:13px 0}
.desk-prefs .dp-row+.dp-row{border-top:1px solid var(--edge)}
.desk-prefs .dp-wide{flex-basis:100%;min-width:0}
.desk-prefs .dp-controls{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.desk-prefs :is(button,input,textarea,select){font:inherit;font-size:13px;line-height:20px;color:inherit;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 10px;box-sizing:border-box;min-width:0;background:var(--dsw-alias-bg-base)}
.desk-prefs :is(select,input.dp-file){width:min(100%,360px);flex:none;text-overflow:ellipsis}
.desk-prefs option{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.desk-prefs button{cursor:pointer;background:transparent}
.desk-prefs button:disabled{opacity:.48;cursor:default}
.desk-prefs button:enabled:where(:not([role=switch])):hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--accent)}
.desk-prefs button[aria-pressed=true],.desk-prefs .dp-primary:enabled{background:color-mix(in srgb,var(--accent) 12%,transparent);border-color:color-mix(in srgb,var(--accent) 65%,transparent);font-weight:600}
.desk-prefs :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.desk-prefs input{flex:1;width:174px;font-variant-numeric:tabular-nums}
.desk-prefs textarea{display:block;width:100%;resize:vertical;min-height:60px}
.desk-prefs .dp-note{font-size:12px;color:var(--muted)}
.desk-prefs [role=alert]{color:var(--dsw-alias-state-error-primary);font-size:13px;display:block}
.desk-prefs .dp-ok{color:var(--dsw-alias-state-success-primary)}
.desk-prefs button[role=switch]{display:flex;background:var(--dsw-alias-state-idle-primary);width:36px;padding:3px;border:0;border-radius:20px}
.desk-prefs button[role=switch]:after{content:'';display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-overlay)}
.desk-prefs button[aria-checked=true]{background:var(--accent);justify-content:flex-end}
.desk-prefs fieldset{border:0;margin:0;padding:0;min-width:0}
.desk-prefs.dp-footer{position:sticky;bottom:0;background:var(--dsw-alias-bg-base);padding:12px 0;z-index:1;margin-top:16px;border-top:1px solid var(--edge)}
.desk-prefs .dp-save{justify-content:flex-end}
.desk-prefs .dp-save>span{flex:1;min-width:8em;font-size:13px;font-weight:600}
.desk-prefs .dp-save .dp-primary:enabled{background:var(--accent);color:var(--dsw-alias-bg-base);padding-inline:16px}
.desk-prefs .dp-save .dp-primary:enabled:hover{filter:brightness(.92)}
.desk-prefs .dp-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;padding:4px;background:var(--dsw-alias-bg-layer-2);border-radius:12px}
.desk-prefs .dp-tabs button{position:relative;border-color:transparent;color:var(--muted);padding:7px 10px}
.desk-prefs .dp-tabs button[aria-selected=true]{background:var(--dsw-alias-bg-base);border-color:var(--edge);font-weight:600;color:inherit}
.desk-prefs .dp-tabs button[data-dirty=true]:after{content:'';position:absolute;right:5px;top:5px;width:6px;height:6px;border-radius:50%;background:var(--accent)}
.desk-prefs input[type=range]{accent-color:var(--accent);padding:0}
.desk-prefs .dp-key input{font-family:ui-monospace,monospace}
.desk-prefs .dp-key button{flex:none}
.desk-prefs .dp-group>summary{padding:12px 0;cursor:pointer;font-weight:500}
.desk-prefs .dp-group>summary+.dp-row{border-top:1px solid var(--edge)}
.desk-prefs .dp-group+.dp-group{margin-top:12px}
.desk-prefs progress{max-width:100%;accent-color:var(--accent)}
.desk-prefs .dp-custom{display:grid;gap:8px;border-left:2px solid var(--edge);padding-left:12px}
.desk-advanced>summary{font-size:14px;cursor:pointer;padding:14px 0;font-weight:600;margin-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
@container (max-width:440px){.desk-prefs .dp-tabs{grid-template-columns:repeat(2,minmax(0,1fr))}.desk-prefs .dp-pick,.desk-prefs .dp-save>span:not(:empty){flex-basis:100%}.desk-prefs .dp-pick button{flex:auto}.desk-prefs .dp-key{width:100%}.desk-prefs .dp-group{padding-inline:12px}}
`

function Preferences({ t, advanced }) {
  const [page, setPage] = useState('general')
  const tabs = useRef({})
  const exclusions = useRef([])
  const [saved, setSaved] = useState(null)
  const [draft, setDraft] = useState(null)
  const [status, setStatus] = useState({})
  const [busy, setBusy] = useState('loading')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const pending = useRef(null)
  const pausedUntil = Number(status.pausedUntil) || 0
  useEffect(() => {
    function syncSettings(event) {
      const until = event.detail?.pausedUntil
      if (Number.isFinite(until)) setStatus(prev => ({ ...prev, pausedUntil: until }))
      const app = event.detail?.excludedApp
      if (typeof app === 'string' && app.trim()) {
        if (pending.current) exclusions.current.push(app)
        setSaved(prev => excludeApp(prev, app))
        setDraft(prev => excludeApp(prev, app))
      }
    }
    window.addEventListener('dsh-desk:settings', syncSettings)
    return () => window.removeEventListener('dsh-desk:settings', syncSettings)
  }, [])
  useEffect(() => {
    if (!(pausedUntil > Date.now())) return
    const timer = setTimeout(() => setStatus(prev => prev.pausedUntil === status.pausedUntil ? { ...prev, pausedUntil: 0 } : prev), pausedUntil - Date.now())
    return () => clearTimeout(timer)
  }, [pausedUntil])
  async function request(operation, data) {
    pending.current?.abort()
    exclusions.current = []
    const controller = pending.current = new AbortController()
    setBusy(operation)
    setError('')
    setMessage('')
    try {
      if (operation === 'open-panel' || operation === 'open-everything') {
        const result = await deskRequest(operation, controller, t('failed'), {})
        if (pending.current !== controller) return
        if (result.ok !== true) throw new Error(t('failed'))
        setMessage('requested')
        return
      }
      if (operation === 'resume' || operation === 'pause') {
        const pause = operation === 'pause'
        const result = await deskRequest('pause', controller, t('failed'), { minutes: pause ? 15 : 0 })
        if (pending.current !== controller) return
        if (result.ok !== true || !Number.isFinite(result.pausedUntil) || (result.pausedUntil > Date.now()) !== pause) throw new Error(t('failed'))
        window.dispatchEvent(new CustomEvent('dsh-desk:settings', { detail: { pausedUntil: result.pausedUntil } }))
        if (!pause) setMessage('resumed')
        return
      }
      const result = await deskRequest(operation === 'retryKeys' ? 'retry' : 'settings', controller, t('failed'), data)
      if (pending.current !== controller) return
      if (!Array.isArray(result.settings?.apps)) throw new Error(t('failed'))
      const next = exclusions.current.reduce(excludeApp, preferences(result.settings))
      setSaved(next)
      setDraft(next)
      setStatus(result.status || {})
      if (operation === 'save') {
        setMessage('saved')
        window.dispatchEvent(new CustomEvent('dsh-desk:settings', { detail: result.settings }))
      }
    } catch (err) {
      if (pending.current === controller) setError(err.name === 'AbortError' ? t('failed') : err.message)
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy('') }
    }
  }
  useEffect(() => {
    request('loading')
    return () => { pending.current?.abort(); pending.current = null }
  }, [])
  if (!draft) return busy ? h('div', { role: 'status' }, t('loading')) : h('div', { role: 'alert' }, error, ' ',
    h('button', { type: 'button', onClick: () => request('loading') }, t('retry')))

  const changed = changedPages(saved, draft)
  const dirty = changed.length > 0
  const hotkey = shortcut(draft.hotkey)
  const captureHotkey = shortcut(draft.captureHotkey)
  const selectionHotkey = shortcut(draft.selectionHotkey) || (!draft.triggers.includes('hotkey') ? saved.selectionHotkey : '')
  const apps = processes(draft.apps)
  const problem = shortcutProblem(draft, hotkey, captureHotkey, selectionHotkey)
    || (draft.selectionEnabled && !draft.actions.length && !draft.custom.length ? 'noActions'
      : draft.custom.some(a => !a.name.trim() || !a.prompt.trim()) ? 'incomplete' : '')
  function change(field, value) {
    setDraft(prev => ({ ...prev, [field]: value }))
    setError('')
    setMessage('')
  }
  function button(text, onClick, props) {
    return h('button', { type: 'button', onClick, ...props }, text)
  }
  const files = binding(draft)
  function toggle(field, ...items) {
    return row(t(field), button(null, () => change(field, !draft[field]), {
      role: 'switch', 'aria-label': t(field), 'aria-checked': draft[field] }), ...items)
  }
  function fileField(field, placeholder, help) {
    return row(t(field), h('input', { className: 'dp-file', 'aria-label': t(field), value: draft[field], spellCheck: false,
      placeholder, onChange: e => change(field, e.target.value) }), note(t(help)))
  }
  const note = text => h('div', { className: 'dp-wide dp-note' }, text)
  const section = (key, ...items) => h(React.Fragment, null, h('h3', null, t(key)), h('div', { className: 'dp-group' }, ...items))
  function choices(field, keys) {
    const multi = field === 'actions' || field === 'triggers'
    return row(t(field), h('div', { role: 'group', 'aria-label': t(field), className: 'dp-controls dp-pick' }, keys.map(key => {
      const selected = multi ? draft[field].includes(key) : draft[field] === key
      const next = multi ? selected ? draft[field].filter(a => a !== key) : [...draft[field], key] : key
      return button((multi && selected ? '✓ ' : '') + (field === 'style' ? { claude: 'Claude', codex: 'Codex', dsh: 'DSH' }[key] : t(key === 'hotkey' ? 'triggerKey' : key)),
        () => change(field, next), { key, 'aria-pressed': selected })
    })))
  }
  function keyRow(field) {
    const info = status[field]
    const isSelection = field === 'selectionHotkey'
    const changed = draft[field] !== saved[field] || (isSelection && (!saved.triggers.includes('hotkey') || draft.selectionEnabled !== saved.selectionEnabled))
    const disabled = !saved[field] || (isSelection && !draft.selectionEnabled)
    const failed = !changed && !disabled && info?.ok === false
    const label = t(field)
    const state = changed ? 'dirty' : disabled ? 'off' : failed ? 'conflict' : info?.ok ? 'active' : 'unknown'
    return row(h('div', null, label, h('div', { className: 'dp-note' + (state === 'active' ? ' dp-ok' : '') },
      t(state), info?.actual && info.actual !== draft[field] && ` · ${t('actual')} ${info.actual}`)),
      h('div', { className: 'dp-controls dp-key' }, h('input', { 'aria-label': label, value: draft[field], spellCheck: false,
        placeholder: field === 'captureHotkey' ? t('off') : isSelection ? 'Alt+Q' : 'Alt+Space', onChange: e => change(field, e.target.value) }),
      h(Recorder, { t, label, change: value => change(field, value) })),
      failed && info.error && h('div', { className: 'dp-wide', role: 'alert' }, info.error))
  }
  function customAction(action, index) {
    const update = (field, value) => change('custom', draft.custom.map((a, i) => i === index ? { ...a, [field]: value } : a))
    return h('div', { className: 'dp-wide dp-custom', key: index },
      h('div', { className: 'dp-controls' }, h('input', { value: action.name, maxLength: 8, placeholder: t('name'),
        'aria-label': `${t('name')} ${index + 1}`, onChange: e => update('name', e.target.value) }),
      button(t('remove'), () => change('custom', draft.custom.filter((_, i) => i !== index)), { 'aria-label': `${t('remove')} ${action.name || index + 1}` })),
      h('textarea', { value: action.prompt, maxLength: 2000, rows: 3, placeholder: t('example'),
        'aria-label': `${t('prompt')} ${index + 1}`, onChange: e => update('prompt', e.target.value) }))
  }
  const retry = ['hotkey', 'captureHotkey'].some(field => saved[field] && status[field]?.ok === false)
  const service = status.selection
  const state = service?.state === 'failed' ? 'failedState' : service?.state
  const readiness = [['native', service?.nativeReady], ['host', service?.hostReady]]
    .filter(([, ready]) => typeof ready === 'boolean').map(([key, ready]) => `${t(key)} · ${t(ready ? 'ready' : 'pending')}`)
  const problemPage = !hotkey || (draft.captureHotkey.trim() && !captureHotkey) || hotkey === captureHotkey ? 'panel' : 'selectText'
  const pageKeys = Object.keys(pages)
  function activate(key) {
    setPage(key)
    tabs.current[key]?.focus()
  }
  function tab(key, index) {
    const unsaved = changed.includes(key)
    return button(t(key), () => setPage(key), {
      key, ref: node => { tabs.current[key] = node }, role: 'tab', id: `desk-tab-${key}`,
      'aria-controls': `desk-pane-${key}`, 'aria-selected': page === key, tabIndex: page === key ? 0 : -1,
      'data-dirty': unsaved, 'aria-label': unsaved ? `${t(key)} · ${t('dirty')}` : t(key),
      onKeyDown: e => {
        const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: pageKeys.length - 1 }[e.key]
        if (typeof target !== 'number') return
        e.preventDefault()
        activate(pageKeys[(target + pageKeys.length) % pageKeys.length])
      },
    })
  }
  function pane(key, ...items) {
    return h('div', { role: 'tabpanel', id: `desk-pane-${key}`, 'aria-labelledby': `desk-tab-${key}`, hidden: page !== key },
      h('div', { className: 'desk-prefs' }, h('fieldset', { disabled: !!busy, 'aria-busy': !!busy }, ...items)),
      key === 'selectText' && advanced)
  }
  const details = (key, ...items) => h('details', { className: 'dp-group' }, h('summary', null, t(key),
    key === 'filter' && h('span', { className: 'dp-note' }, ` · ${t(draft.filter)} (${apps.length})`)), ...items)
  return h('div', null,
    h('div', { className: 'desk-prefs' }, h('div', { role: 'tablist', className: 'dp-tabs', 'aria-label': t('title') }, pageKeys.map(tab))),
    pane('general', section('defaults', h(Defaults, { t, draft, change })),
      section('look', choices('style', ['claude', 'codex', 'dsh']), choices('theme', ['system', 'light', 'dark']))),
    pane('panel',
    section('keys', keyRow('hotkey'), keyRow('captureHotkey'), row(note(t('keyHelp')),
      button(t('openPanel'), () => request('open-panel')),
      retry && button(t('retryKeys'), () => request('retryKeys', {}), { disabled: dirty }))),
    section('history', toggle('keepPanelHistory', note(t('historyHelp'))))),
    pane('selectText',
    section('selection', toggle('selectionEnabled',
      h('div', { className: 'dp-wide dp-controls dp-note', role: 'status' },
        h('span', { className: state === 'running' ? 'dp-ok' : '' }, t(service?.enabled === false ? 'off' : state || 'unknown')),
        service?.enabled && readiness.join(' / '), button(t('refresh'), () => request('loading'), { disabled: dirty })),
      service?.lastError && h('div', { className: 'dp-wide', role: 'alert' }, service.lastError)),
      pausedUntil > Date.now() ? row(h('span', { role: 'status' }, `${t('paused')} ${new Date(pausedUntil).toLocaleString()}`),
        button(t('resume'), () => request('resume'))) : saved.selectionEnabled && row(button(t('pause'), () => request('pause'))),
      toggle('keepSelectionHistory')),
    section('activation',
      choices('triggers', ['auto', 'hotkey', 'ctrl', 'right']),
      draft.triggers.includes('hotkey') && keyRow('selectionHotkey'),
      draft.triggers.includes('hotkey') && saved.triggers.includes('hotkey') && saved.selectionEnabled && status.selectionHotkey?.ok === false
        && row(button(t('retryKeys'), () => request('retryKeys', {}), { disabled: dirty })),
      (draft.triggers.includes('ctrl') || draft.triggers.includes('right')) && row(`${t('holdMs')} · ${draft.holdMs}`,
        h('input', { type: 'range', 'aria-label': t('holdMs'), min: 350, max: 1500, step: 1, value: draft.holdMs,
          onChange: e => change('holdMs', Number(e.target.value)) }), draft.triggers.includes('right') && note(t('rightHelp')))),
    section('toolbar',
      choices('actions', actions), row(`${t('custom')} · ${draft.custom.length}/8`,
        button('+ ' + t('add'), () => change('custom', [...draft.custom, { name: '', prompt: '' }]), { disabled: draft.custom.length >= 8 }),
        draft.custom.length > 0 && note(t('hint', { token: '{{text}}' })), ...draft.custom.map(customAction))),
    details('filter',
      choices('filter', ['deny', 'allow']), row(h('textarea', { rows: 3, spellCheck: false, value: draft.apps, 'aria-label': t('apps'),
        placeholder: 'chrome.exe\nnotepad.exe', onChange: e => change('apps', e.target.value) }), note(t('appHelp')))),
    draft.filter === 'allow' && !apps.length && h('div', { role: 'alert' }, t('empty'))),
    pane('search',
      section('files', toggle('everythingEnabled', !files.everythingEnabled && note(t('off'))),
        files.everythingEnabled && h(Connection, { key: JSON.stringify(files), t, data: files }),
        files.everythingEnabled && row(button(t('openEverything'), () => request('open-everything'),
          { disabled: !files.everythingPath || changed.includes('search') }), (!files.everythingPath || changed.includes('search')) && note(t('pathHelp')))),
      files.everythingEnabled && details('connection', fileField('everythingInstance', '1.5a', 'instanceHelp'),
        fileField('everythingPath', 'C:\\Program Files\\Everything\\Everything.exe', 'pathHelp'))),
    h('div', { className: 'desk-prefs dp-footer' }, h('div', { className: 'dp-controls dp-save' },
      h('span', { role: error || problem ? 'alert' : 'status', className: message && !dirty ? 'dp-ok' : '' },
        error || (problem ? t(problem) : busy ? t('busy') : dirty ? `${t('changedPages')} · ${changed.map(key => t(key)).join(' / ')}` : message ? `✓ ${t(message)}` : ''), busy && h('progress')),
      problem && page !== problemPage && button(`${t('editPage')} · ${t(problemPage)}`, () => activate(problemPage)),
      dirty && button(t('reset'), () => { setDraft(saved); setError(''); setMessage('') }, { disabled: !!busy }),
      button(t(changed.length > 1 ? 'saveAll' : 'save'), () => request('save', { ...draft, ...files, hotkey, captureHotkey, selectionHotkey, apps }),
        { className: 'dp-primary', disabled: !!busy || !dirty || !!problem }))))
}

function Icon({ size = 16 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('rect', { x: 2, y: 3, width: 20, height: 14, rx: 3 }), h('path', { d: 'M12 17v4m-5 0h10M6 8l3 2-3 2m6 0h5' }))
}

exports.apply = function apply(ctx, config, SettingsSection) {
  ctx.effect(() => ctx.locale.register(id, copy))
  const t = ctx.locale.bind(id)
  function Page() {
    const advanced = SettingsSection && h('details', { className: 'desk-advanced' }, h('summary', null, t('advanced')), h(SettingsSection, { ctx }))
    return h(React.Fragment, null, h('style', null, css), h(Preferences, { t, advanced }))
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id, order: 40, label: () => t('title'), locale: id }, Page))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id }, Icon))
}

})(require,preferences);
return {inject:['slots','locale'],apply(ctx,config){overlay.apply(ctx); preferences.apply(ctx,config,overlay.SettingsSection)}}
}})