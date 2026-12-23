declare module 'pdfmake/build/pdfmake.js' {
  export type Content = string | { [key: string]: unknown };
  export interface DocumentDefinition {
    content: Content[];
    footer?: (page: number, pages: number) => Content;
    pageBreakBefore?: (
      node: { headlineLevel?: number },
      around: { getFollowingNodesOnPage(): unknown[]; getNodesOnNextPage(): unknown[] },
    ) => boolean;
    [key: string]: unknown;
  }
  const pdfMake: {
    addVirtualFileSystem(files: Record<string, string>): void;
    addFonts(fonts: Record<string, Record<string, string>>): void;
    createPdf(definition: DocumentDefinition): { getBuffer(): Promise<Uint8Array> };
  };
  export default pdfMake;
}
declare module 'pdfmake/build/vfs_fonts.js' {
  const files: Record<string, string>;
  export default files;
}
