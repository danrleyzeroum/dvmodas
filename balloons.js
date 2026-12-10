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

  function layout(context, width, height, balloon) {
    const [ymin, xmin, ymax, xmax] = balloon.box_2d.map((value) => Math.max(0, Math.min(1000, Number(value))));
    const x = width * xmin / 1000;
    const y = height * ymin / 1000;
    const boxWidth = width * (xmax - xmin) / 1000;
    const boxHeight = height * (ymax - ymin) / 1000;
    if (boxWidth < 2 || boxHeight < 2) return null;

    const insetX = Math.min(4, boxWidth * 0.03);
    const insetY = Math.min(4, boxHeight * 0.03);
    const borderWidth = 1;
    const textWidth = Math.max(1, boxWidth - (insetX + borderWidth) * 2);
    const minFontSize = Math.max(1, Math.min(7, boxHeight * 0.22, boxWidth * 0.12));
    let fontSize = Math.max(minFontSize, Math.min(30, boxHeight * 0.28, boxWidth * 0.16));
    let lines;
    const measureLines = () => {
      context.font = `700 ${fontSize}px Arial, sans-serif`;
      lines = wrapText(context, balloon.translated, textWidth);
    };
    const fits = () => lines.length * fontSize * 1.15 <= boxHeight - (insetY + borderWidth) * 2 &&
      lines.every((line) => context.measureText(line).width <= textWidth);
    measureLines();
    while (!fits() && fontSize > minFontSize) {
      fontSize = Math.max(minFontSize, fontSize - Math.max(0.25, fontSize * 0.08));
      measureLines();
    }
    while (!fits() && fontSize > 1) {
      fontSize = Math.max(1, fontSize - Math.max(0.25, fontSize * 0.08));
      measureLines();
    }

    return {
      x, y, boxWidth, boxHeight, fontSize, lines,
      insetX, insetY, lineHeight: fontSize * 1.15, borderWidth
    };
  }

  function draw(context, width, height, balloons) {
    for (const balloon of parse(balloons)) {
      const box = layout(context, width, height, balloon);
      if (!box) continue;
      const { x, y, boxWidth, boxHeight, fontSize, lines, insetX, insetY, lineHeight, borderWidth } = box;
      const radius = Math.min(12, boxHeight / 4, boxWidth / 4);
      const strokeInset = borderWidth / 2;
      const shapeX = x + strokeInset;
      const shapeY = y + strokeInset;
      const shapeWidth = boxWidth - borderWidth;
      const shapeHeight = boxHeight - borderWidth;
      context.beginPath();
      if (typeof context.roundRect === 'function') {
        context.roundRect(shapeX, shapeY, shapeWidth, shapeHeight, radius);
      } else {
        context.moveTo(shapeX + radius, shapeY);
        context.arcTo(shapeX + shapeWidth, shapeY, shapeX + shapeWidth, shapeY + shapeHeight, radius);
        context.arcTo(shapeX + shapeWidth, shapeY + shapeHeight, shapeX, shapeY + shapeHeight, radius);
        context.arcTo(shapeX, shapeY + shapeHeight, shapeX, shapeY, radius);
        context.arcTo(shapeX, shapeY, shapeX + shapeWidth, shapeY, radius);
      }
      context.fillStyle = '#fff';
      context.strokeStyle = '#151515';
      context.lineWidth = borderWidth;
      context.fill();
      context.stroke();
      context.fillStyle = '#111';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.font = `700 ${fontSize}px Arial, sans-serif`;
      const firstY = y + boxHeight / 2 - (lines.length - 1) * lineHeight / 2;
      lines.forEach((line, index) => context.fillText(line, x + boxWidth / 2, firstY + index * lineHeight));
    }
  }

  window.QIABalloons = Object.freeze({ parse, isStructured, layout, draw });
})();
