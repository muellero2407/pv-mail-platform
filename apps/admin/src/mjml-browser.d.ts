declare module "mjml-browser" {
  interface MjmlError {
    line: number;
    message: string;
    tagName: string;
    formattedMessage: string;
  }
  export default function mjml2html(
    mjml: string,
    options?: { validationLevel?: "strict" | "soft" | "skip"; minify?: boolean; keepComments?: boolean; fonts?: Record<string, string> },
  ): { html: string; errors: MjmlError[] };
}
