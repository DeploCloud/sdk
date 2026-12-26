// Words after which a "/" starts a regular expression, not a division.
const BEFORE_REGEX = new Set(
  "return typeof instanceof in of new delete void throw case do else yield await extends".split(
    " ",
  ),
);
// Before a "{" these make it an object literal; anything else opens a block (refusing more, never less).
const BEFORE_OBJECT = new Set(
  "( [ , = ? ! ~ + - * / % & | ^ < > w:in w:of w:typeof w:void w:delete w:instanceof w:new w:await w:case w:throw w:extends".split(
    " ",
  ),
);
// What may stand right before a member name in an object literal or a class body.
const BEFORE_KEY = new Set(["{", ",", "*", "w:get", "w:set", "w:async", "w:static"]);
// What a browser or a module loader resolves to another host: http(s): and protocol-relative.
const REMOTE = /^(?:https?:|[/\\]{2})/i;
const ESCAPE = /\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})/g;

const isSpace = (c: number) =>
  c <= 32 ||
  c === 0xa0 ||
  c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 ||
  c === 0x2029 ||
  c === 0x202f ||
  c === 0x205f ||
  c === 0x3000 ||
  c === 0xfeff;
const isNewline = (c: string | undefined) =>
  c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isHex = (c: string | undefined) =>
  isDigit(c) || (c !== undefined && ((c >= "a" && c <= "f") || (c >= "A" && c <= "F")));
const isWord = (c: string | undefined) =>
  c !== undefined &&
  ((c >= "a" && c <= "z") ||
    (c >= "A" && c <= "Z") ||
    isDigit(c) ||
    c === "_" ||
    c === "$" ||
    (c.charCodeAt(0) >= 0x80 && !isSpace(c.charCodeAt(0))));
const unescapeWord = (raw: string) =>
  raw.replace(ESCAPE, (_, a, b) => {
    const code = parseInt(a ?? b, 16);
    return code > 0x10ffff ? "" : String.fromCodePoint(code);
  });

/**
 * What check 7 refuses in a JavaScript file: a free `eval`, `new Function`, or an import of a remote
 * module. One linear pass over the tokens that skips strings, comments and regular expressions.
 */
export function codeFinding(src: string): string | null {
  const n = src.length;
  // Open braces inside each template substitution the scan is in.
  const braces: number[] = [];
  // The last two tokens: "w:<word>", "p:<property>", "lit", "num" or a punctuator.
  let prev = "";
  let prev2 = "";
  // A line break since the last token: `return` then a new line then "{" opens a block.
  let newline = false;
  const push = (token: string) => {
    prev2 = prev;
    prev = token;
    newline = false;
  };
  // What each open "(", "[", "{" and "${" is: "object" and "class" hold member names.
  const open: string[] = [];
  // The depth at which the body of a class just named will open, or -1.
  let classAt = -1;
  // The next character that is not a space or a comment.
  const peek = (from: number) => {
    let j = from;
    while (j < n) {
      if (isSpace(src.charCodeAt(j))) j++;
      else if (src[j] === "/" && src[j + 1] === "/") while (j < n && !isNewline(src[j])) j++;
      else if (src[j] === "/" && src[j + 1] === "*") {
        const end = src.indexOf("*/", j + 2);
        j = end < 0 ? n : end + 2;
      } else return src[j];
    }
    return undefined;
  };
  // After `a++` a "/" divides and a "{" opens a block.
  const afterUpdate = () => (prev === "+" || prev === "-") && prev2 === prev;
  const braceKind = () => {
    if (classAt === open.length) return "class";
    if (prev === ":") return open.at(-1) === "object" ? "object" : "block";
    if (prev === "w:return" || prev === "w:yield") return newline ? "block" : "object";
    if (prev === ">" && prev2 === "=") return "block";
    if (afterUpdate()) return "block";
    return BEFORE_OBJECT.has(prev) ? "object" : "block";
  };
  // `a.eval`, `a?.eval`, `{ eval: 1 }`, `{ eval() {} }` and a class's `eval() {}` name no global.
  const isMemberName = (after: number) => {
    if (prev === "." && prev2 !== ".") return true;
    const where = open.at(-1);
    const next = peek(after);
    if (where === "object") return BEFORE_KEY.has(prev) && (next === ":" || next === "(");
    return (
      where === "class" &&
      (BEFORE_KEY.has(prev) || prev === "}" || prev === ";") &&
      (next === "(" || next === "=")
    );
  };
  const isSpecifier = () =>
    prev === "w:from" || prev === "w:import" || (prev === "(" && prev2 === "w:import");
  const regexAllowed = () =>
    prev.startsWith("w:")
      ? BEFORE_REGEX.has(prev.slice(2))
      : !(
          afterUpdate() ||
          prev === ")" ||
          prev === "]" ||
          prev === "lit" ||
          prev === "num" ||
          prev.startsWith("p:")
        );
  const remote = (text: string) => {
    const url = text.replace(/[\t\n\r]/g, "").trimStart();
    return REMOTE.test(url) ? `a remote import ("${url.slice(0, 100)}")` : null;
  };

  let i = 0;
  if (src.startsWith("#!")) while (i < n && !isNewline(src[i])) i++;
  while (i < n) {
    const c = src[i] as string;
    if (isSpace(c.charCodeAt(0))) {
      if (isNewline(c)) newline = true;
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < n && !isNewline(src[i])) i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const j = end < 0 ? n : end + 2;
      if (/[\n\r\u2028\u2029]/.test(src.slice(i, j))) newline = true;
      i = j;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n" && src[j] !== "\r")
        j += src[j] === "\\" ? 2 : 1;
      const found = isSpecifier() ? remote(src.slice(i + 1, j)) : null;
      if (found) return found;
      push("lit");
      i = j + 1;
    } else if (c === "`" || (c === "}" && braces.at(-1) === 0)) {
      // A template, or its text after a substitution: up to its end or the next "${".
      if (c === "}") {
        braces.pop();
        open.pop();
      }
      let j = i + 1;
      while (j < n && src[j] !== "`" && !(src[j] === "$" && src[j + 1] === "{"))
        j += src[j] === "\\" ? 2 : 1;
      const found = c === "`" && isSpecifier() ? remote(src.slice(i + 1, j)) : null;
      if (found) return found;
      if (src[j] === "$") {
        braces.push(0);
        open.push("${");
        push("{");
        i = j + 2;
      } else {
        push("lit");
        i = j + 1;
      }
    } else if (c === "/" && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && !isNewline(src[j]) && (inClass || src[j] !== "/")) {
        if (src[j] === "\\") j++;
        else if (src[j] === "[") inClass = true;
        else if (src[j] === "]") inClass = false;
        j++;
      }
      j++;
      while (isWord(src[j])) j++;
      push("lit");
      i = j;
    } else if ((isWord(c) && !isDigit(c)) || (c === "\\" && src[i + 1] === "u")) {
      let j = i;
      while (j < n) {
        if (src[j] === "\\" && src[j + 1] === "u") {
          j += 2;
          if (src[j] === "{") {
            j++;
            while (isHex(src[j])) j++;
            if (src[j] === "}") j++;
          } else j += 4;
        } else if (isWord(src[j])) j++;
        else break;
      }
      const raw = src.slice(i, j);
      const word = raw.includes("\\") ? unescapeWord(raw) : raw;
      if (word === "eval" && !isMemberName(j)) return "eval";
      if (word === "Function" && prev === "w:new") return "new Function";
      if (word === "class" && prev !== "." && /[{\w$\\]/.test(peek(j) ?? "")) classAt = open.length;
      push((prev === "." ? "p:" : "w:") + word);
      i = j;
    } else if (isDigit(c)) {
      while (isWord(src[i]) || (src[i] === "." && isDigit(src[i + 1]))) i++;
      push("num");
    } else {
      if (braces.length && (c === "{" || c === "}"))
        braces.push((braces.pop() as number) + (c === "{" ? 1 : -1));
      if (c === "{") {
        const kind = braceKind();
        if (kind === "class") classAt = -1;
        open.push(kind);
      } else if (c === "(" || c === "[") open.push(c);
      else if (c === "}" || c === ")" || c === "]") {
        open.pop();
        if (classAt > open.length) classAt = -1;
      }
      push(c);
      i++;
    }
  }
  return null;
}
