(() => {
  function isValidBalloon(item) {
    if (!item || !Array.isArray(item.box_2d) || item.box_2d.length !== 4 ||
        !item.box_2d.every((coordinate) => Number.isFinite(Number(coordinate))) ||
        typeof item.translated !== 'string') return false;
    const [ymin, xmin, ymax, xmax] = item.box_2d.map(Number);
    return ymin >= 0 && xmin >= 0 && ymax <= 1000 && xmax <= 1000 && ymax > ymin && xmax > xmin;
  }

  function parse(value) {
    let data = value;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); }
      catch { return []; }
    }
    if (!Array.isArray(data)) return [];
    return data.filter(isValidBalloon);
  }

  function isStructured(value) {
    let data = value;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); }
      catch { return false; }
    }
    return Array.isArray(data) && data.every(isValidBalloon);
  }

  function wrapText(context, text, maxWidth) {
    const lines = [];
    for (const paragraph of String(text).split(/\r?\n/)) {
      let line = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const candidate = line ? `${line} ${word}` : word;
        if (context.measureText(candidate).width <= maxWidth || !line) {
          line = candidate;
        } else {
          lines.push(line);
          line = word;
        }
      }
      if (line) lines.push(line);
    }
    return lines;
  }

  function layout(context, width, height, balloon, minimumFontSize) {
    const [ymin, xmin, ymax, xmax] = balloon.box_2d.map((value) => Math.max(0, Math.min(1000, Number(value))));
    let x = width * xmin / 1000;
    let y = height * ymin / 1000;
    let boxWidth = width * (xmax - xmin) / 1000;
    let boxHeight = height * (ymax - ymin) / 1000;
    if (boxWidth < 2 || boxHeight < 2) return null;

    const minFontSize = Number.isFinite(minimumFontSize) ? Math.max(7, minimumFontSize) : Math.max(7, width * 0.014);
    const thinBox = boxHeight < minFontSize * 1.55;
    if (thinBox) {
      const horizontalPadding = Math.min(width * 0.05, boxWidth * 0.05);
      const right = Math.min(width, x + boxWidth + horizontalPadding);
      x = Math.max(0, x - horizontalPadding);
      boxWidth = right - x;
    }

    const insetX = Math.min(5, boxWidth * 0.06);
    const insetY = Math.min(5, boxHeight * 0.12, boxWidth * 0.06);
    const textWidth = Math.max(1, boxWidth - insetX * 2);
    let fontSize = Math.max(minFontSize, Math.min(30, boxHeight * 0.28, boxWidth * 0.16));
    let lines;
    const measureLines = () => {
      context.font = `700 ${fontSize}px Arial, sans-serif`;
      lines = wrapText(context, balloon.translated, textWidth);
    };
    measureLines();
    while (lines.length * fontSize * 1.15 > boxHeight - insetY * 2 && fontSize > minFontSize) {
      fontSize = Math.max(minFontSize, fontSize - 1);
      measureLines();
    }

    if (thinBox) {
      const requiredHeight = lines.length * fontSize * 1.15 + Math.max(insetY, fontSize * 0.12) * 2;
      if (requiredHeight > boxHeight) {
        const centerY = y + boxHeight / 2;
        boxHeight = Math.min(height, requiredHeight);
        y = Math.max(0, Math.min(height - boxHeight, centerY - boxHeight / 2));
      }
    }

    return {
      x, y, boxWidth, boxHeight, fontSize, lines,
      insetX, insetY, lineHeight: fontSize * 1.15
    };
  }

  function draw(context, width, height, balloons) {
    for (const balloon of parse(balloons)) {
      const box = layout(context, width, height, balloon);
      if (!box) continue;
      const { x, y, boxWidth, boxHeight, fontSize, lines, insetX, insetY, lineHeight } = box;
      const radius = Math.min(12, boxHeight / 4, boxWidth / 4);
      context.beginPath();
      if (typeof context.roundRect === 'function') {
        context.roundRect(x, y, boxWidth, boxHeight, radius);
      } else {
        context.moveTo(x + radius, y);
        context.arcTo(x + boxWidth, y, x + boxWidth, y + boxHeight, radius);
        context.arcTo(x + boxWidth, y + boxHeight, x, y + boxHeight, radius);
        context.arcTo(x, y + boxHeight, x, y, radius);
        context.arcTo(x, y, x + boxWidth, y, radius);
      }
      context.fillStyle = '#fff';
      context.strokeStyle = '#151515';
      context.lineWidth = Math.max(1, Math.min(3, fontSize / 7));
      context.fill();
      context.stroke();
      context.fillStyle = '#111';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.font = `700 ${fontSize}px Arial, sans-serif`;
      const firstY = y + boxHeight / 2 - (lines.length - 1) * lineHeight / 2;
      lines.forEach((line, index) => context.fillText(line, x + boxWidth / 2, firstY + index * lineHeight, boxWidth - insetX * 2));
    }
  }

  window.QIABalloons = Object.freeze({ parse, isStructured, layout, draw });
})();
