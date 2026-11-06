declare module 'markdown-it' {
  interface Token {
    content: string;
    attrGet(name: string): string | null;
  }
  export default class MarkdownIt {
    constructor(options?: { html?: boolean; linkify?: boolean; breaks?: boolean });
    render(text: string): string;
    renderer: { rules: Record<string, ((tokens: Token[], index: number) => string) | undefined> };
  }
}
