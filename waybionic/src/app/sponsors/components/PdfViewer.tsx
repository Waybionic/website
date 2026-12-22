"use client";

import { useEffect, useRef } from "react";
import type { PDFDocumentLoadingTask } from "pdfjs-dist";

export default function PdfViewer({ file }: { file: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | undefined;

    async function render() {
      // Loaded on demand: pdf.js is large and needs browser globals that prerendering lacks.
      // The legacy build includes polyfills for older browsers. Use the minified file: names
      // in pdf.mjs clash with webpack's own and break the page under `next dev`.
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.min.mjs");
      if (cancelled) return;
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();

      loadingTask = pdfjs.getDocument({ url: file, isEvalSupported: false });
      const pdf = await loadingTask.promise;
      if (cancelled || !containerRef.current) return;
      containerRef.current.innerHTML = "";

      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        if (cancelled || !containerRef.current) return;
        // render at 2x for sharpness, scale down w/ css
        const viewport = page.getViewport({ scale: 2 });

        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.width = "100%";
        canvas.style.display = "block";

        if (i > 1) {
          const divider = document.createElement("div");
          divider.style.cssText = "width:100%;height:8px;background:#f0ebf8;flexShrink:0;";
          containerRef.current.appendChild(divider);
        }
        containerRef.current.appendChild(canvas);
        await page.render({ canvas, viewport }).promise;
      }
    }

    render().catch((error) => {
      if (!cancelled) console.error("The PDF could not be displayed.", error);
    });

    return () => {
      cancelled = true;
      void loadingTask?.destroy();
    };
  }, [file]);

  return <div ref={containerRef} style={{ width: "100%" }} />;
}
