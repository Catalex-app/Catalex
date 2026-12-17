import { jsPDF } from "jspdf";
import type { Plugin } from "vite";
import type { SynctexSourceMap } from "../src/renderer/lib/latex-compiler";

// Keep visible text from the handful of commands used in the demo fixtures.
function demoText(chunk: string) {
  return chunk
    .replace(
      /\\(?:documentclass|usepackage|pagestyle|label)(?:\[[^\]]*\])?\{[^}]*\}/g,
      "",
    )
    .replace(/\\(?:begin|end)\{[^}]*\}(?:\[[^\]]*\])?/g, "")
    .replace(/\\\\(?:\[[^\]]*\])?/g, " ")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/\\%/g, "%")
    .replace(/[{}$]/g, "")
    .replace(/[~&]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Lay out the demo's text and source boxes in the same PDF point coordinates.
function renderDemo(source: string, file: string) {
  const content = source.replace(/(?<!\\)%[^\r\n]*/g, "");
  const options = /\\documentclass\s*\[([^\]]*)\]/.exec(content)?.[1] ?? "";
  const landscape =
    /\blandscape\b/.test(options) || file === "landscape-notes.tex";
  const pdf = new jsPDF({
    unit: "pt",
    format: options.includes("letterpaper") ? "letter" : "a4",
    orientation: landscape ? "landscape" : "portrait",
    putOnlyUsedFonts: true,
  });
  // jsPDF otherwise inserts the current time and a random document ID.
  pdf.setCreationDate("D:20000101000000+00'00'");
  pdf.setFileId("00000000000000000000000000000000");
  const sourceMap: SynctexSourceMap = { inputs: { 1: file }, boxes: [] };
  const margin = 54;
  const width = pdf.internal.pageSize.getWidth() - margin * 2;
  const bottom = pdf.internal.pageSize.getHeight() - margin;
  let y = margin;

  for (const [index, raw] of content.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) {
      if (y > margin) y += 6;
      continue;
    }
    if (line.startsWith("\\begin{tabular}")) continue;
    for (const [part, chunk] of line
      .split(/\\(?:newpage|clearpage)\b/)
      .entries()) {
      if (part) {
        pdf.addPage();
        y = margin;
      }
      const title = chunk.startsWith("\\title{");
      const heading = /^\\(section|subsection|paragraph)\b/.test(chunk);
      const text = demoText(chunk);
      if (!text) continue;

      const size = title ? 20 : heading ? 15 : 11;
      pdf
        .setFont("times", title || heading ? "bold" : "normal")
        .setFontSize(size);
      if (heading) y += 8;
      for (const row of pdf.splitTextToSize(text, width)) {
        if (y + size > bottom) {
          pdf.addPage();
          y = margin;
        }
        pdf.text(row, margin, y + size);
        sourceMap.boxes.push({
          page: pdf.getNumberOfPages(),
          x: margin,
          y,
          width: pdf.getTextWidth(row),
          height: size + 3,
          sources: [{ tag: 1, line: index + 1 }],
        });
        y += size + 5;
      }
    }
  }
  return {
    pdf: Buffer.from(pdf.output("arraybuffer")).toString("base64"),
    sourceMap,
  };
}

/** Local browser demo only; not included in the packaged application. */
export function demoLatex(): Plugin {
  return {
    name: "demo-latex",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__demo/compile", async (req, res) => {
        const origin = req.headers.origin;
        if (
          req.method !== "POST" ||
          !origin ||
          origin !== `http://${req.headers.host}` ||
          !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) ||
          !["comment-workspace", "onboarding-demo"].includes(
            String(req.headers["x-catalex-demo"] ?? ""),
          )
        ) {
          res.writeHead(403).end("Local demo requests only.");
          return;
        }
        try {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 512 * 1024) throw new Error("Demo source is too large.");
            chunks.push(Buffer.from(chunk));
          }
          const { source, engine, file } = JSON.parse(
            Buffer.concat(chunks).toString(),
          );
          if (
            typeof source !== "string" ||
            typeof file !== "string" ||
            !["xelatex", "pdflatex", "lualatex"].includes(engine)
          ) {
            throw new Error("Invalid demo source or compiler.");
          }
          const result = renderDemo(source, file);
          res
            .writeHead(200, {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            })
            .end(JSON.stringify(result));
        } catch (error) {
          res
            .writeHead(400, { "Content-Type": "text/plain" })
            .end(
              error instanceof Error ? error.message : "Invalid demo source.",
            );
        }
      });
    },
  };
}
