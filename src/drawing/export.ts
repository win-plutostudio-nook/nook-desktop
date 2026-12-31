import { base64, download } from "../storage";
export async function saveDrawing(
  group: SVGGElement,
  name: string,
  format: "png" | "svg",
) {
  const box = group.getBBox(),
    w = Math.ceil(box.width) + 64,
    h = Math.ceil(box.height) + 64;
  const root = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  root.setAttribute("width", String(w));
  root.setAttribute("height", String(h));
  root.setAttribute("viewBox", `${box.x - 32} ${box.y - 32} ${w} ${h}`);
  root.setAttribute("color", "#292922");
  const bg = document.createElementNS(root.namespaceURI, "rect");
  bg.setAttribute("x", String(box.x - 32));
  bg.setAttribute("y", String(box.y - 32));
  bg.setAttribute("width", String(w));
  bg.setAttribute("height", String(h));
  bg.setAttribute("fill", "#fafaf7");
  root.append(bg, group.cloneNode(true));
  if (group.querySelector("text[font-family]")) {
    const style = document.createElementNS(root.namespaceURI, "style");
    const families = [["Excalifont", "Excalifont"]];
    if (/[^\x00-\xff]/.test(group.textContent || ""))
      families.push(["Xiaolai", "NookHand"]);
    for (const [family, file] of families) {
      const binary = await fetch("/fonts/" + file + ".woff2").then((r) =>
        r.blob(),
      );
      style.textContent +=
        "@font-face{font-family:" +
        family +
        ";src:url(data:font/woff2;base64," +
        (await base64(binary)) +
        ") format('woff2')}";
      if (format === "svg") {
        const notice = await fetch("/fonts/" + family + "-OFL.txt").then((r) =>
          r.text(),
        );
        const info = document.createElementNS(root.namespaceURI, "metadata");
        info.textContent = notice;
        root.append(info);
      }
    }
    root.prepend(style);
  }
  const svg = new XMLSerializer().serializeToString(root);
  let blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  if (format === "png") {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement("canvas"),
        scale = Math.min(2, 8192 / w, 8192 / h, Math.sqrt(16000000 / (w * h)));
      canvas.width = Math.ceil(w * scale);
      canvas.height = Math.ceil(h * scale);
      canvas
        .getContext("2d")!
        .drawImage(img, 0, 0, canvas.width, canvas.height);
      blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject())),
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  await download(name + "." + format, blob);
}
