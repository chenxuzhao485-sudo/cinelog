/* 原创影院夜景。所有几何、星点和楼窗均在本地生成，每次布局保持一致。 */
export function skyline() {
  let seed = 2718;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  let lights = "", buildings = "";
  for (let n=0;n<315;n++) {
    const x=Math.floor(random()*900), y=Math.floor(random()*440);
    lights += n%29 ? `<circle cx="${x}" cy="${y}" r="${(.3+random()).toFixed(1)}" opacity="${(.2+random()*.6).toFixed(2)}"/>`
      : `<path transform="translate(${x} ${y})" d="M0-5 1-1 4 0 1 1 0 5-1 1-4 0-1-1Z"/>`;
  }
  for(let layer=0;layer<2;layer++) {
    for(let x=-5;x<900;) {
      const w=12+Math.floor(random()*30);
      const y=515+layer*47-Math.floor(random()*(55+Math.abs(x-450)*.12));
      const fill=layer?"#0a1022":"#212439";
      buildings+=`<path fill="${fill}" d="M${x} 600V${y}h${w}V600Z"/>`;
      if (y<449) buildings+=`<path fill="${fill}" d="M${x+4} ${y}v-11h${w-8}v11ZM${x+w/2} ${y}v-28h1v28Z"/>`;
      let wins="";
      for(let j=x+4;j<x+w-4;j+=6) for(let k=y+6;k<594;k+=9) {
        if(random()<.4) wins+=`M${j} ${k}h2v4h-2Z`;
      }
      buildings+=`<path d="${wins}" fill="${layer?"#ffd997":"#de9c68"}" opacity="${(.12+random()*.54).toFixed(2)}"/>`;
      x+=w+1;
    }
  }
  return `<svg class="os-scene" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 600" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="osSky" x2="0" y2="1">
        <stop stop-color="#090e21"/><stop offset=".55" stop-color="#202d50"/>
        <stop offset=".82" stop-color="#755062"/><stop offset="1" stop-color="#ec995e"/>
      </linearGradient>
      <radialGradient id="osHaze"><stop stop-color="#ffc17b" stop-opacity=".7"/><stop offset="1" stop-color="#f3905a" stop-opacity="0"/></radialGradient>
      <linearGradient id="osBeam" x2="0" y2="1"><stop stop-color="#ffe1a5" stop-opacity="0"/><stop offset="1" stop-color="#fff0cf" stop-opacity=".42"/></linearGradient>
      <linearGradient id="osShade" x2="0" y2="1"><stop stop-color="#080c1a" stop-opacity="0"/><stop offset="1" stop-color="#070a14"/></linearGradient>
    </defs>
    <path fill="url(#osSky)" d="M0 0H900V600H0Z"/>
    <ellipse cx="420" cy="520" rx="500" ry="170" fill="url(#osHaze)"/>
    <g fill="#ffe9be">${lights}</g>
    <path fill="#ffc374" opacity=".26" d="M0 454 119 432 205 460 323 411 446 481 604 442 693 455 832 423 900 441V600H0Z"/>
    <path fill="url(#osBeam)" d="M149 514 242 34 380 46 157 514ZM158 514 0 110 0 250 151 514ZM766 486 501 84 640 83 774 486ZM766 486 900 169 900 267 773 486Z"/>
    ${buildings}
    <path fill="url(#osShade)" d="M0 472H900V600H0Z"/>
  </svg>`;
}

// 蛇形路径与按钮共用坐标，换行在外侧转弯。
export function layout(count, small) {
  const columns = Math.min(count, small ? 3 : count<=10 ? 5 : 4);
  const rows = Math.ceil(count/columns);
  const width = small ? 360 : 800;
  // 竖版票根在相邻两排折返处也要留出选中标记的空间。
  const gap = small ? 196 : 230;
  const height = rows*gap+(small?32:42);
  const points = Array.from({length:count},(_,i)=>{
    const row = Math.floor(i/columns);
    const size = Math.min(columns,count-row*columns);
    const j = row%2 ? size-i%columns-1 : i%columns;
    const x = width*(.5 + (j-(size-1)/2)*.93/columns);
    const y = gap*(row+.5) + 6 + (j%2?1:-1)*(small?4:8);
    return {x,y,row};
  });
  const links = points.slice(1).map((b,i)=>{
    const a=points[i];
    const bend = a.row === b.row ? (a.x+b.x)/2 : a.x>width/2 ? width-4 : 4;
    return `M${a.x} ${a.y} C${bend} ${a.y} ${bend} ${b.y} ${b.x} ${b.y}`;
  });
  return {points,links,width,height};
}
