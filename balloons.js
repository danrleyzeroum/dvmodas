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

  function draw(context, width, height, balloons) {
    for (const balloon of parse(balloons)) {
      const [ymin, xmin, ymax, xmax] = balloon.box_2d.map((value) => Math.max(0, Math.min(1000, Number(value))));
      const x = width * xmin / 1000;
      const y = height * ymin / 1000;
      const boxWidth = width * (xmax - xmin) / 1000;
      const boxHeight = height * (ymax - ymin) / 1000;
      if (boxWidth < 2 || boxHeight < 2) continue;

      const inset = Math.min(5, boxWidth * 0.06, boxHeight * 0.12);
      const textWidth = Math.max(1, boxWidth - inset * 2);
      let fontSize = Math.max(7, Math.min(30, boxHeight * 0.28, boxWidth * 0.16));
      let lines;
      do {
        context.font = `700 ${fontSize}px Arial, sans-serif`;
        lines = wrapText(context, balloon.translated, textWidth);
        if (lines.length * fontSize * 1.15 <= boxHeight - inset * 2 || fontSize <= 7) break;
        fontSize = Math.max(7, fontSize - 1);
      } while (true);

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
      const lineHeight = fontSize * 1.15;
      const firstY = y + boxHeight / 2 - (lines.length - 1) * lineHeight / 2;
      lines.forEach((line, index) => context.fillText(line, x + boxWidth / 2, firstY + index * lineHeight, textWidth));
    }
  }

  window.QIABalloons = Object.freeze({ parse, isStructured, draw });
})();
