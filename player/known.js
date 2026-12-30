// Which shader texts the translator here has already found right. Games compile thousands of shaders, ask after each one whether it went well, and use a few;
// the translation (about a millisecond) is only made for those. A pure function of the text: the page keeps the sums from one start to the next, for as long as the translator is the same.
export const sum = (text, a = 0x811c9dc5, b = 0x9e3779b9) => {
	for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b + c | 0, 0x85ebca6b); b ^= b >>> 13; }
	return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36) + '.' + text.length.toString(36);
};
const MOST = 20000;
export class Known {
	constructor(list = []) { this.good = new Set(list); this.news = []; }
	key(s) { return s.sum ??= sum(s.src, s.type); }
	has(s) { return this.good.has(this.key(s)); }
	add(s) { const k = this.key(s); if (!this.good.has(k) && this.good.size < MOST) { this.good.add(k); this.news.push(k); } }
	/** What came in since the last call. */
	take() { const n = this.news; this.news = []; return n; }
}
/** The page's side: the list lies in localStorage, behind the sum of the translator's own text. */
const NAME = 'shaders';
export async function load() {
	try {
		const version = sum(await (await fetch(new URL('./glsl.js', import.meta.url))).text()), old = (localStorage.getItem(NAME) ?? '').split(' '), list = old[0] === version ? old.slice(1) : [];
		return { list, add(news) { list.push(...news); try { localStorage.setItem(NAME, [version, ...list.slice(0, MOST)].join(' ')); } catch { /* no room: then not */ } } };
	} catch { return { list: [], add() {} }; }
}
export const forget = () => { try { localStorage.removeItem(NAME); } catch { /* not allowed: nothing is there */ } };
