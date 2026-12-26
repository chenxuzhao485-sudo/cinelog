// 以截面曲线构造金像和底座。只在打开陈列柜时创建模型，静止时不重绘。
const TAU = Math.PI * 2;
function sculpture() {
  const vertices=[], indices=[];
  // 横截面 [高度, 半宽, 半深, 中心横坐标, 中心深度]
  function loft(rows, metal=1, relief, steps=48, slices=4) {
    const rings=[];
    const profile=rows.map(([y,w,d=w,x=0,z=0])=>[y,w,d,x,z]);
    const last=rows.length-1;
    for(let k=0;k<=last*slices;k++){
      const j=Math.min(last-1,Math.floor(k/slices)), t=k/slices-j;
      const [y,w,d,x,z]=profile[j].map((v,i)=>{
        const a=profile[Math.max(0,j-1)][i], b=profile[j+1][i], c=profile[Math.min(last,j+2)][i];
        return v+.5*t*(b-a+t*(2*a-5*v+4*b-c+t*(3*(v-b)+c-a)));
      });
      const ring=[];
      for(let n=0;n<steps;n++){
        const u=Math.sin(n*TAU/steps), v=Math.cos(n*TAU/steps);
        const p=[x+u*w,y,z+v*d];
        if(relief) relief(p,u,v);
        ring.push(p);
      }
      rings.push(ring);
    }
    const base=vertices.length/7;
    for(let j=0;j<rings.length;j++)for(let n=0;n<steps;n++){
      const next=(n+1)%steps, r=rings[j], p=r[n];
      const [ax,ay,az]=r[next].map((v,k)=>v-r[(n+steps-1)%steps][k]);
      const [bx,by,bz]=rings[Math.min(j+1,rings.length-1)][n].map((v,k)=>v-rings[Math.max(j-1,0)][n][k]);
      vertices.push(...p,ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx,metal);
      if(j){
        const a=base+(j-1)*steps+n,b=base+(j-1)*steps+next;
        indices.push(a,b,a+steps,b,b+steps,a+steps);
      }
    }
  }
  // 黑曜石台座与抛光黄铜包边
  function tier(y,h,r,m=1,bevel=.03){
    const b=Math.min(h*.36,bevel);
    loft([[y,.001],[y,r-b],[y+b*.28,r-b*.28],[y+b,r],[y+h-b,r],
      [y+h-.28*b,r-.28*b],[y+h,r-b],[y+h,.001]],m,null,96,1);
  }
  tier(.02,.12,1.52,0);tier(.14,.044,1.49);tier(.184,.78,1.44,0,.065);
  tier(.964,.09,1.49);tier(1.054,.095,1.38,0);
  tier(1.149,.145,1.21);tier(1.294,.08,1.07);tier(1.374,.095,.86);
  // 躯干、颈部和脸部浮雕
  const bell=t=>Math.exp(-t*t);
  loft([[5.45,.2,.23],[5.7,.56,.38],[6.08,.638,.43],[6.55,.553,.35],
    [6.85,.57,.38],[7.26,.675,.405],[7.59,.795,.47],[7.9,.88,.5],
    [8.14,.965,.413],[8.28,.851,.354],[8.45,.473,.305],[8.57,.33,.286],
    [8.8,.305,.276],[9.06,.29,.254]],1,(p,u,v)=>{
      const x=Math.abs(p[0]), y=p[1];
      if(v>0) p[2]+=v*(.092*bell((x-.39)/.31)*bell((y-7.85)/.25)
        -.038*bell((y-7.574)/.05)*bell((x-.4)/.29)
        +.04*bell((y-8.2-x*.09)/.07)-.036*bell(x/.06)*bell((y-7.9)/.42)
        +.035*bell((x-.16)/.14)*bell((y-6.85)/.6));
      else p[2]+=v*(.075*bell((x-.39)/.31)*bell((y-7.92)/.43)-.045*bell(x/.07));
    },64,6);
  loft([[8.87,.04,.07,0,.217],[8.91,.17,.194,0,.136],[9.04,.277,.317,0,.074],
    [9.23,.343,.4,0,.013],[9.47,.383,.426],[9.72,.365,.414],[9.88,.288,.339],
    [9.98,.14,.19],[10.01,.006,.006]],1,(p,u,v)=>{
      const x=Math.abs(p[0]),y=p[1];
      p[1]-=.11;
      if(v<=0)return;
      const g=(a,b,w,h)=>bell((x-a)/w)*bell((y-b)/h);
      p[2]+=v*(.058*g(.135,9.47+.12*x,.17,.048)-.052*g(.14,9.393,.102,.05)
        +.03*g(.14,9.39,.081,.019)+.095*g(0,9.326,.052,.16)+.076*g(.015,9.244,.058,.041)
        +.035*g(.064,9.23,.05,.035)+.051*g(.197,9.274,.102,.093)
        +.025*g(.037,9.151,.093,.025)-.021*g(.026,9.122,.122,.012)
        +.025*g(.018,9.094,.09,.027)+.042*g(0,8.991,.139,.071));
    },96,10);
  for (const side of [-1,1]){
    function part(rows,relief) {
      loft(rows.map(([y,w,d,x,z])=>[y,w,d,x*side,z]),1,relief);
    }
    part([[9.04,.02,.025,.315,0],[9.13,.05,.07,.346,0],[9.29,.045,.084,.375,-.01],[9.34,.012,.02,.373,-.02]]);
    part([[1.44,.158,.34,.17,.13],[1.5,.177,.417,.18,.155],[1.61,.162,.351,.18,.114],
      [1.72,.146,.22,.17,.014],[1.9,.128,.153,.17,-.016],[2.27,.174,.214,.195,-.039],
      [2.92,.253,.304,.248,-.096],[3.22,.235,.292,.253,-.068],[3.68,.19,.204,.229,.02],
      [3.87,.211,.242,.238,.059],[4.07,.207,.233,.235,.04],[4.43,.274,.31,.259,.02],
      [5.15,.355,.394,.313,-.012],[5.7,.356,.415,.305,-.02],[6.04,.326,.406,.295,-.031],
      [6.32,.212,.26,.238,-.025],[6.43,.014,.014,.206,0]],(p,u,v)=>{
        if(v>0)p[2]+=v*(.042*bell((p[1]-3.88)/.128)*bell(u/.58)
          +.03*bell((p[1]-2.92)/.68)*bell((u+.18*side)/.27)
          +.04*bell((p[1]-5.07)/.7)*bell((u+.22*side)/.52));
      });
    part([[6.66,.065,.063,.754,.21],[6.72,.163,.196,.787,.228],
      [6.9,.213,.257,.821,.204],[7.24,.222,.272,.879,.117],
      [7.6,.241,.315,.92,.052],[7.89,.262,.331,.941,.015],
      [8.1,.26,.332,.91,0],[8.25,.191,.26,.871,0],[8.31,.05,.075,.823,0]]);
    // 前臂以横向截面扫掠，双手在剑柄上交叠
    const lift=side>0?.09:-.09;
    loft([[-.16,.04,.05,0,.669],[-.08,.125,.149,0,.684],[.055,.145,.159,0,.687],[.18,.125,.14,0,.681],
      [.33,.132,.16,0,.646],[.6,.186,.195,0,.52],[.795,.186,.208,0,.36],[.933,.129,.156,0,.246],[.99,.01,.012,0,.2]],
      1,p=>{const t=p[1];p[1]=p[0]+7.264+lift-(.422+lift)*Math.max(t,0);p[0]=side*t;},40,5);
  }
  // 剑刃和护手
  loft([[1.43,.068,.039,0,.608],[5.6,.09,.05,0,.608],[6.91,.11,.054,0,.608]],
    1,null,4,1);
  loft([[6.89,.066,.041,0,.61],[7.15,.08,.06,0,.651],[7.525,.065,.055,0,.665],[7.59,.085,.072,0,.67],[7.674,.006,.006,0,.67]]);
  loft([[6.855,.041,.025,0,.64],[6.92,.41,.082,0,.64],[6.984,.37,.064,0,.64],[7.035,.067,.044,0,.64]]);
  return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices)};
}

// 用柔光箱和暗面模拟展厅倒影，避免为每座奖杯载入环境贴图。
const vertex=`
attribute vec3 pos, normal;
attribute float metal;
uniform float yaw;
varying vec3 vN, vP, local;
varying float gold;
void main(){
  float c=cos(yaw),s=sin(yaw);
  mat3 turn=mat3(c,0.,-s,0.,1.,0.,s,0.,c);
  mat3 tilt=mat3(1.,0.,0.,0.,.997,.078,0.,-.078,.997);
  vP=tilt*turn*(pos-vec3(0.,5.,0.));
  local=pos;
  vN=tilt*turn*normalize(normal);
  gold=metal;
  gl_Position=vec4(vP.x/1.92,vP.y/5.25,-vP.z/5.,1.);
}`;
const fragment=`
precision highp float;
varying vec3 vN,vP,local;
varying float gold;
uniform sampler2D plaque;
float panel(vec3 r,vec3 d,float w,float h,float blur){
  d=normalize(d);
  vec3 right=normalize(cross(d,vec3(0.,1.,0.)));
  vec2 uv=abs(vec2(dot(r,right),dot(r,cross(right,d))));
  vec2 k=1.-smoothstep(vec2(w,h)-blur,vec2(w,h)+blur,uv);
  return k.x*k.y*step(.0,dot(d,r));
}
void main(){
  vec3 N=normalize(vN);
  vec3 V=normalize(vec3(0.,0.,35.)-vP);
  if(dot(N,V)<0.)N=-N;
  vec3 r=reflect(-V,N);
  float rim=pow(1.-clamp(dot(N,V),0.,1.),3.);
  float l=.038+.53*pow(max(r.y,0.),2.)+.24*rim+.145*smoothstep(-.68,.38,-r.y);
  l+=.88*panel(r,vec3(-1.,.34,.48),.4,.79,.2);
  l+=1.96*panel(r,vec3(-1.,.34,.48),.18,.77,.058);
  l+=1.18*panel(r,vec3(.74,.05,.66),.102,.77,.052);
  l+=.37*panel(r,vec3(.96,.1,.58),.36,.82,.22);
  l+=2.7*panel(r,vec3(.2,.91,-.17),.48,.48,.19);
  l+=2.33*panel(r,vec3(.59,.17,-.87),.22,.72,.101);
  l+=1.39*panel(r,vec3(-.45,.2,-.83),.094,.88,.051);
  l+=.74*panel(r,vec3(-.06,-.69,.51),.79,.095,.058);
  l+=.49*panel(r,vec3(-.22,.1,1.),.039,.65,.045);
  vec3 tint=mix(vec3(.042,.052,.068),vec3(1.72,.94,.175),gold);
  vec3 light=tint*l+gold*vec3(.065,.02,.001);
  light+=vec3(1.,.84,.58)*max(l-1.6,0.)*.52;
  vec3 color=pow(1.-exp(-light),vec3(.70));
  if(local.y>.24 && local.y<.90 && local.z>0.){
    vec2 uv=vec2(.5+atan(local.x,local.z)/1.65,(.90-local.y)/.66);
    if(uv.x>=0. && uv.x<=1.){
      float engraving=texture2D(plaque,uv).a;
      color=mix(color,vec3(1.,.82,.45)*(.97+.20*l),engraving);
    }
  }
  gl_FragColor=vec4(color,1.);
}`;

export function createStatue(canvas){
  const gl=canvas.getContext("webgl",{alpha:true,antialias:true,powerPreference:"low-power"});
  if(!gl) return null;
  const program=gl.createProgram();
  for(const [type,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const shader=gl.createShader(type);
    gl.shaderSource(shader,src);
    gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const {vertices,indices}=sculpture();
  [gl.ARRAY_BUFFER,gl.ELEMENT_ARRAY_BUFFER].forEach((target,i)=>{
    const b=gl.createBuffer();
    gl.bindBuffer(target,b);
    gl.bufferData(target,i?indices:vertices,gl.STATIC_DRAW);
  });
  for(const [name,size,offset] of [["pos",3,0],["normal",3,12],["metal",1,24]]){
    const a=gl.getAttribLocation(program,name);
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a,size,gl.FLOAT,false,28,offset);
  }
  gl.enable(gl.DEPTH_TEST);
  const angle=gl.getUniformLocation(program,"yaw");
  // 标签随圆柱表面旋转，背面不显示年份。
  const label=document.createElement("canvas");
  label.width=512;
  label.height=144;
  const ctx=label.getContext("2d");
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  function engrave(year){
    ctx.clearRect(0,0,label.width,label.height);
    ctx.textAlign="center";
    ctx.font='bold 118px "Times New Roman",serif';
    ctx.fillText(String(year),256,112);
    ctx.fillRect(22,71,85,4);
    ctx.fillRect(405,71,85,4);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,label);
  }
  engrave("");
  function draw(yaw){
    gl.uniform1f(angle,yaw);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_SHORT,0);
  }
  return {draw,engrave};
}

// 奖杯柜用同一块画布，避免翻看历届奖项时重复占用图形上下文。
let canvas, model, angle;
function turn(value){
  angle=(value%360+360)%360;
  canvas.setAttribute("aria-valuenow",Math.floor(angle));
  model.draw(angle*Math.PI/180);
}
export function showStatue(holder,year){
  if(!canvas){
    canvas=document.createElement("canvas");
    canvas.width=384;
    canvas.height=1050;
    canvas.tabIndex=0;
    canvas.setAttribute("role","slider");
    canvas.setAttribute("aria-label","旋转金像，左右方向键调整");
    canvas.setAttribute("aria-valuemin","0");
    canvas.setAttribute("aria-valuemax","359");
    model=createStatue(canvas);
    if(!model)return false;
    let drag=null;
    canvas.addEventListener("webglcontextlost",()=>{
      canvas.parentElement?.classList.remove("os-live");
      canvas.closest("dialog")?.querySelector(".os-turn")?.setAttribute("hidden","");
      canvas.remove();
      canvas=model=null;
    });
    canvas.onpointerdown=e=>{
      canvas.setPointerCapture(e.pointerId);
      drag={x:e.clientX,angle};
    };
    canvas.onpointermove=e=>{
      if(drag&&canvas.hasPointerCapture(e.pointerId))turn(drag.angle+1.25*(e.clientX-drag.x));
    };
    canvas.onlostpointercapture=()=>{drag=null;};
    canvas.onkeydown=e=>{
      const keys={ArrowLeft:angle-15,ArrowRight:angle+15,ArrowDown:angle-15,ArrowUp:angle+15,Home:0,End:359};
      if(Object.hasOwn(keys,e.key)){e.preventDefault();turn(keys[e.key]);}
    };
  }
  if(!model)return false;
  holder.append(canvas);
  model.engrave(year);
  turn(348);
  holder.classList.add("os-live");
  return true;
}
