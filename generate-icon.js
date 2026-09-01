const { createCanvas } = require('canvas');
const fs = require('fs');
const path = require('path');

const sizes = [256, 128, 64, 48, 32, 16];

function drawIcon(ctx, size) {
    const s = size / 256;
    
    ctx.clearRect(0, 0, size, size);

    const bgGrad = ctx.createLinearGradient(0, 0, size, size);
    bgGrad.addColorStop(0, '#1e293b');
    bgGrad.addColorStop(1, '#0f172a');
    ctx.fillStyle = bgGrad;
    roundRect(ctx, 8 * s, 8 * s, 240 * s, 240 * s, 36 * s);
    ctx.fill();

    ctx.save();
    
    const bedGrad = ctx.createLinearGradient(0, 100 * s, 0, 184 * s);
    bedGrad.addColorStop(0, '#d4a574');
    bedGrad.addColorStop(1, '#b8865a');
    ctx.fillStyle = bedGrad;

    roundRect(ctx, 40 * s, 100 * s, 16 * s, 84 * s, 4 * s);
    roundRect(ctx, 56 * s, 100 * s, 8 * s, 84 * s, 2 * s);
    roundRect(ctx, 40 * s, 164 * s, 176 * s, 12 * s, 4 * s);
    roundRect(ctx, 200 * s, 148 * s, 16 * s, 36 * s, 4 * s);
    roundRect(ctx, 184 * s, 148 * s, 8 * s, 36 * s, 2 * s);
    roundRect(ctx, 44 * s, 176 * s, 8 * s, 24 * s, 2 * s);
    roundRect(ctx, 204 * s, 176 * s, 8 * s, 24 * s, 2 * s);
    ctx.fill();

    ctx.fillStyle = '#f1f5f9';
    roundRect(ctx, 56 * s, 148 * s, 144 * s, 20 * s, 4 * s);
    ctx.fill();

    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.ellipse(82 * s, 140 * s, 22 * s, 10 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    const blanketGrad = ctx.createLinearGradient(0, 132 * s, 0, 148 * s);
    blanketGrad.addColorStop(0, '#60a5fa');
    blanketGrad.addColorStop(1, '#3b82f6');
    ctx.fillStyle = blanketGrad;
    ctx.beginPath();
    ctx.moveTo(78 * s, 140 * s);
    ctx.quadraticCurveTo(100 * s, 132 * s, 140 * s, 132 * s);
    ctx.quadraticCurveTo(180 * s, 132 * s, 200 * s, 140 * s);
    ctx.lineTo(200 * s, 148 * s);
    ctx.quadraticCurveTo(140 * s, 150 * s, 80 * s, 148 * s);
    ctx.closePath();
    ctx.fill();

    ctx.globalAlpha = 0.6;
    ctx.fillStyle = '#fef3c7';
    ctx.beginPath();
    ctx.arc(192 * s, 56 * s, 16 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = bgGrad;
    ctx.beginPath();
    ctx.arc(186 * s, 50 * s, 13 * s, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#fef3c7';
    ctx.font = `${18 * s}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fontWeight = '300';
    ctx.fillText('z', 100 * s, 98 * s);
    ctx.font = `${14 * s}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText('z', 120 * s, 82 * s);
    ctx.font = `${11 * s}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText('z', 136 * s, 70 * s);

    ctx.restore();
}

function roundRect(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
}

console.log('Generating icons...');

sizes.forEach(size => {
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext('2d');
    drawIcon(ctx, size);
    
    const buffer = canvas.toBuffer('image/png');
    const outputPath = path.join(__dirname, 'assets', `icon-${size}.png`);
    fs.writeFileSync(outputPath, buffer);
    console.log(`Generated: icon-${size}.png`);
});

console.log('All icons generated successfully!');
