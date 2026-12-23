// travel_detail.js — 精細版走行模組（3D 演示：「看軌道」教學的走行機構、換手示範；還有放到維修區地面、透視時離鏡頭近的天車，vehicle.js fineTravel）
// 全廠模擬的其他天車繼續用 travel_mechanism.js 的簡化版，所以工廠裡的效能不受影響。
// 來源：OHT_Travel_Model_V31（照實車照片細修：扇形換手齒輪、電控面、安裝擋板、步進馬達、感測器橫桿…）。
// 跟簡化版的差別：回轉軸承以下的連接座比較長（車廂要往下 0.10 m 才接得上）；create(ox, -1) 會把整組轉 180°，
// 讓前面那組的電控面朝向後面那組。尺寸與傳動是示意，不是製造資料。OHT_TRAVEL 共用 travel_mechanism.js 的。
const OHTTravelDetail = (() => {
 // V27 換手扇形齒輪：兩片在中間咬合。上手時咬合點在扇形尾端、下手時轉到扇形中間（實物照片下手狀態齒已經用掉約一半）
 const GEAR_A1=Math.PI+.1, GEAR_A0=GEAR_A1-1.9, GEAR_ROT_DOWN=Math.PI-(GEAR_A0+GEAR_A1)/2, GEAR_ROT_UP=0;
 const T=THREE;
 const material=(color,metalness,roughness)=>new T.MeshStandardMaterial({color,metalness,roughness});
 const metal=material(0xabb2b8,.50,.42),dark=material(0x24272c,.20,.55),rubber=material(0xd9d4b3,0,.70),hub=material(0xb9c1c7,.65,.27),wire=material(0x202328,0,.8);
 function mesh(parent,geo,mat,x=0,y=0,z=0){const o=new T.Mesh(geo,mat);o.position.set(x,y,z);parent.add(o);return o}
 // Rounded motor shell: quarter-circle fillets, unchanged overall radius and length.
 function roundedCylinder(r,h,b){
  b=Math.min(b,r*.45,h*.45);const p=[new T.Vector2(0,-h/2),new T.Vector2(r-b,-h/2)];
  for(let j=1;j<=10;j++){const a=j*Math.PI/20;p.push(new T.Vector2(r-b+b*Math.sin(a),-h/2+b*(1-Math.cos(a))))}
  p.push(new T.Vector2(r,h/2-b));
  for(let j=1;j<=10;j++){const a=j*Math.PI/20;p.push(new T.Vector2(r-b+b*Math.cos(a),h/2-b+b*Math.sin(a)))}
  p.push(new T.Vector2(0,h/2));return new T.LatheGeometry(p,96);
 }
 const box=(p,w,h,d,m,x=0,y=0,z=0)=>mesh(p,new T.BoxGeometry(w,h,d),m,x,y,z);
 function beam(p,a,b,w,d,m){const va=new T.Vector3(...a),vb=new T.Vector3(...b),o=box(p,w,va.distanceTo(vb),d,m);o.position.copy(va).add(vb).multiplyScalar(.5);o.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),vb.sub(va).normalize());return o}
 function bolt(p,x,y,z,axis='y'){
  const group=new T.Group();group.position.set(x,y,z);p.add(group);if(axis==='z')group.rotation.x=Math.PI/2;if(axis==='x')group.rotation.z=Math.PI/2;
  mesh(group,new T.CylinderGeometry(.018,.018,.003,24),hub);
  const shape=new T.Shape();shape.absarc(0,0,.013,0,Math.PI*2,false);const hole=new T.Path();for(let i=0;i<6;i++){const a=-i*Math.PI/3;const x=Math.cos(a)*.006,z=Math.sin(a)*.006;i?hole.lineTo(x,z):hole.moveTo(x,z)}hole.closePath();shape.holes.push(hole);
  const geo=new T.ExtrudeGeometry(shape,{depth:.011,bevelEnabled:true,bevelSize:.001,bevelThickness:.001,bevelSegments:1,curveSegments:12});geo.rotateX(-Math.PI/2);mesh(group,geo,hub,0,.001,0);
 }
 function plate(p,points,depth,x,y,z){const shape=new T.Shape();points.forEach(([a,b],i)=>i?shape.lineTo(a,b):shape.moveTo(a,b));shape.closePath();const geo=new T.ExtrudeGeometry(shape,{depth,bevelEnabled:true,bevelSize:.004,bevelThickness:.003,bevelSegments:2});return mesh(p,geo,metal,x,y,z)}
 function cable(p,points,r=.005){const curve=new T.CatmullRomCurve3(points.map(v=>new T.Vector3(...v)));return mesh(p,new T.TubeGeometry(curve,28,r,8,false),wire)}
 function wheel(p,r,width,x,y,z,axis,role){const group=new T.Group();group.position.set(x,y,z);p.add(group);if(axis==='x')group.rotation.z=Math.PI/2;
  const tire=[new T.Vector2(0,-width/2)];for(let j=0;j<=6;j++){const a=j*Math.PI/12;tire.push(new T.Vector2(r*.91+r*.09*Math.sin(a),-width/2+width*.12*(1-Math.cos(a))))}tire.push(new T.Vector2(r,width*.38));for(let j=6;j>=0;j--){const a=j*Math.PI/12;tire.push(new T.Vector2(r*.91+r*.09*Math.sin(a),width/2-width*.12*(1-Math.cos(a))))}
  tire.push(new T.Vector2(0,width/2));
  mesh(group,new T.LatheGeometry(tire,56),rubber);
  for(const sign of [-1,1]){
   // Shallow dished metal insert, recessed bearing and flush solid axle cap.
   const dish=[new T.Vector2(r*.36,-.006),new T.Vector2(r*.48,-.006),new T.Vector2(r*.68,.002),new T.Vector2(r*.70,.008),new T.Vector2(r*.56,.008),new T.Vector2(r*.42,-.001),new T.Vector2(r*.36,-.001)];
   const insert=mesh(group,new T.LatheGeometry(dish,56),hub,0,sign*(width/2-.002),0);if(sign<0)insert.rotation.x=Math.PI;
   mesh(group,new T.CylinderGeometry(r*.37,r*.37,.008,40),dark,0,sign*(width/2-.003),0);
   mesh(group,new T.CylinderGeometry(r*.28,r*.28,.010,32),metal,0,sign*(width/2+.002),0);
  }
  if(role)for(const sign of [-1,1]){
   for(const rr of [.43,.57]){const race=mesh(group,new T.TorusGeometry(r*rr,r*.018,8,48),hub,0,sign*(width/2+.008),0);race.rotation.x=Math.PI/2}
   for(let i=0;i<8;i++){const a=i*Math.PI/4;mesh(group,new T.SphereGeometry(r*.055,8,6),hub,Math.cos(a)*r*.48,sign*(width/2+.008),Math.sin(a)*r*.48)}
  }
  if(!role&&axis==='x')for(const sign of [-1,1]){
   // V26: 驅動輪輪轂（實物）：中心一圈 6 顆內六角螺絲
   for(let i=0;i<6;i++){const a=i*Math.PI/3,cx=Math.cos(a)*r*.2,cz=Math.sin(a)*r*.2;
    mesh(group,new T.CylinderGeometry(.011,.011,.008,16),hub,cx,sign*(width/2+.011),cz);
    mesh(group,new T.CylinderGeometry(.0055,.0055,.002,6),dark,cx,sign*(width/2+.0155),cz);}
   mesh(group,new T.CylinderGeometry(.016,.016,.002,20),dark,0,sign*(width/2+.0075),0);
  }
  if(axis==='x'||role){
   // Axle orientation stays fixed; only the inner rotor spins around its local axle.
   // 走行輪（有動力）、下導輪（沒動力，貼著軌道下緣被帶著轉）、換手輪（碰到導軌才轉）都各自可以轉
   const rotor=new T.Group();rotor.userData.role=role||'travelWheel';rotor.userData.r=r;rotor.userData.side=Math.sign(x)||1;
   for(const child of [...group.children])rotor.add(child);
   group.add(rotor);
  }
  return group;
 }
 const all=new T.Group();const carriers=[],units=[],rail=new T.Group();
 function unit(z){const u=new T.Group();u.position.z=z;all.add(u);units.push(u);
  // Bearing frame and hollow base with mounting screws.
  for(const x of [-.35,.35])box(u,.07,.065,.65,metal,x,.08,0);
  for(const zz of [-.29,.29]){box(u,.77,.065,.06,metal,0,.08,zz);for(const x of [-.31,0,.31])bolt(u,x,.114,zz)}
  // Central drive motor points along travel direction; it remains fixed during switching.
  const motorPaint=material(0x111317,.48,.24);
  // Photo-based motor, elongated housing with fixed rear mounting face.
  const shape=new T.Shape(); const r=.018,w=.255,h=.255;
  shape.moveTo(-w/2+r,-h/2);shape.lineTo(w/2-r,-h/2);shape.quadraticCurveTo(w/2,-h/2,w/2,-h/2+r);shape.lineTo(w/2,h/2-r);shape.quadraticCurveTo(w/2,h/2,w/2-r,h/2);shape.lineTo(-w/2+r,h/2);shape.quadraticCurveTo(-w/2,h/2,-w/2,h/2-r);shape.lineTo(-w/2,-h/2+r);shape.quadraticCurveTo(-w/2,-h/2,-w/2+r,-h/2);
  mesh(u,new T.ExtrudeGeometry(shape,{depth:.49,bevelEnabled:true,bevelSize:.006,bevelThickness:.006,bevelSegments:3,curveSegments:12}),motorPaint,0,.26,-.535);
  const flange=mesh(u,roundedCylinder(.15,.09,.008),metal,0,.26,.025);flange.rotation.x=Math.PI/2;
  const cap=mesh(u,roundedCylinder(.139,.14,.018),motorPaint,0,.26,-.595);cap.rotation.x=Math.PI/2;
  const screwSteel=material(0xc4c8cc,.82,.23), socketDark=material(0x24262a,.45,.48);
  function motorScrew(x,y,z){
   const g=new T.Group();g.position.set(x,y,z);g.rotation.x=-Math.PI/2;u.add(g);
   mesh(g,new T.CylinderGeometry(.019,.019,.004,40),screwSteel,0,.002,0);
   const sh=new T.Shape();sh.absarc(0,0,.014,0,Math.PI*2,false);
   const hole=new T.Path();for(let j=0;j<6;j++){const t=-j*Math.PI/3;const xx=.007*Math.cos(t),yy=.007*Math.sin(t);j?hole.lineTo(xx,yy):hole.moveTo(xx,yy)}hole.closePath();sh.holes.push(hole);
   const geo=new T.ExtrudeGeometry(sh,{depth:.009,bevelEnabled:true,bevelSize:.002,bevelThickness:.002,bevelSegments:3,curveSegments:24});geo.rotateX(-Math.PI/2);
   mesh(g,geo,screwSteel,0,.005,0);mesh(g,new T.CylinderGeometry(.007,.007,.002,6),socketDark,0,.005,0);
  }
  for(const x of [-.108,.108])for(const y of [.152,.368])motorScrew(x,y,-.553);
  box(u,.06,.15,.12,motorPaint,.139,.23,-.56);
  box(u,.035,.12,.085,hub,.182,.23,-.56);
  for(let i=0;i<3;i++)box(u,.004,.008,.055,dark,.201,.195+i*.035,-.56);
  cable(u,[[.18,.30,-.56],[.20,.37,-.48],[.24,.40,-.285],[.29,.38,-.12]],.012);
  const label=material(0xe4e4df,.05,.7);box(u,.13,.002,.09,label,0,.395,-.285);
  for(let i=0;i<4;i++)box(u,.085-i*.008,.002,.004,dark,0,.397,-.315+i*.012);
  box(u,.072,.072,.002,label,0,.24,-.666);
  const warning=material(0xb52227,.05,.55);mesh(u,new T.TorusGeometry(.026,.003,8,40),warning,0,.24,-.668);
  const slash=box(u,.005,.052,.002,warning,0,.24,-.669);slash.rotation.z=.75;
  mesh(u,new T.ExtrudeGeometry(shape,{depth:.025,bevelEnabled:true,bevelSize:.012,bevelThickness:.005,bevelSegments:3,curveSegments:16}),motorPaint,0,.26,-.545);
  mesh(u,new T.ExtrudeGeometry(shape,{depth:.022,bevelEnabled:true,bevelSize:.017,bevelThickness:.003,bevelSegments:3,curveSegments:16}),hub,0,.26,-.045);
  for(const x of [-.132,.132])for(const y of [.128,.392])motorScrew(x,y,-.050);
  // Raised longitudinal cast edges and recessed top panel.
  const edgePaint=material(0x202328,.55,.28);
  for(const x of [-.119,.119])box(u,.012,.012,.445,edgePaint,x,.391,-.285);
  box(u,.209,.003,.365,motorPaint,0,.392,-.29);
  // Front cap concentric shoulder and rounded lip.
  const lip=mesh(u,roundedCylinder(.137,.025,.008),edgePaint,0,.26,-.646);lip.rotation.x=Math.PI/2;
  // Connector shell with stepped metal retaining tabs.
  for(const yy of [.18,.28])box(u,.012,.023,.092,hub,.207,yy,-.56);
  for(const yy of [.20,.235,.27])box(u,.006,.007,.062,socketDark,.208,yy,-.56);
  for(let j=0;j<5;j++)box(u,.038,.006,.026,edgePaint,.18,.305+j*.008,-.56+j*.012);

  const seam=mesh(u,roundedCylinder(.141,.018,.004),dark,0,.26,-.558);seam.rotation.x=Math.PI/2;
  box(u,.008,.135,.10,hub,.202,.23,-.56);
  for(const y of [.177,.283])bolt(u,.209,y,-.56,'x');

  const gear=mesh(u,new T.CylinderGeometry(.142,.142,.21,48),metal,0,.26,.18);gear.rotation.x=Math.PI/2;
  const band=mesh(u,new T.CylinderGeometry(.145,.145,.025,48),hub,0,.26,.11);band.rotation.x=Math.PI/2;
  // Smooth black motor cover with a cast square flange, as seen in the end-on photo.
  const frontCover=mesh(u,roundedCylinder(.145,.065,.012),dark,0,.25,.31);frontCover.rotation.x=Math.PI/2;
  plate(u,[[-.15,-.15],[.15,-.15],[.17,-.12],[.17,.12],[.14,.15],[-.14,.15],[-.17,.12],[-.17,-.12]],.025,0,.26,.245);
  for(const x of [-.127,.127])for(const yy of [.135,.365])bolt(u,x,yy,.2745,'z');
  const shaft=mesh(u,new T.CylinderGeometry(.035,.035,.66,32),hub,0,.205+(.002/.52),0);shaft.rotation.z=Math.PI/2;
  for(const side of [-1,1]){const collar=mesh(u,new T.CylinderGeometry(.060,.060,.06,32),dark,side*.24,.205+(.002/.52),0);collar.rotation.z=Math.PI/2;}
  box(u,.065,.13,.07,metal,.155,.22,.30);
  for(let j=0;j<4;j++)box(u,.010,.008,.064,dark,.192,.175+j*.026,.30);

  // Photo-visible central upright supports; no assumed motor or internal linkage.
  for(const zz of [-.20,.20]){
   // Continuous support from the fixed frame to the central upright; no floating bracket.
   box(u,.13,.027,.085,metal,0,.413,zz);
   box(u,.072,.073,.046,metal,0,.461,zz);
   for(const xx of [-.043,.043])bolt(u,xx,.431,zz);
   for(const side of [-1,1])beam(u,[side*.055,.425,zz],[side*.020,.520,zz],.018,.022,metal);
   box(u,.045,.13,.035,metal,0,.560,zz);
   box(u,.075,.022,.055,metal,0,.625,zz);
   for(const yy of [.52,.56,.60])bolt(u,0,yy,zz+(zz>0?.022:-.022),'z');
  }
  plate(u,[[-.36,.09],[-.36,.36],[-.28,.40],[.28,.40],[.36,.36],[.36,.09],[.30,.09],[.30,.33],[-.30,.33],[-.30,.09]],.022,0,0,-.265);
  for(const x of [-.32,-.19,.19,.32])bolt(u,x,.36,-.273,'z');
  for(const side of [-1,1]){
   box(u,.08,.25,.46,metal,side*.31,.22,0);
   // Stepped machined side pillars and their outer retaining plates.
   const pillarPoints=side>0?[[.255,.08],[.365,.08],[.365,.35],[.34,.38],[.30,.38],[.30,.31],[.255,.31]]:[[-.365,.08],[-.255,.08],[-.255,.31],[-.30,.31],[-.30,.38],[-.34,.38],[-.365,.35]];
   plate(u,pillarPoints,.06,0,0,.205);
   box(u,.023,.18,.11,hub,side*.37,.29,.205);
   for(const yy of [.20,.27,.34])bolt(u,side*.382,yy,.205,'x');
   wheel(u,.205,.09,side*.44,.205+(.002/.52),0,'x');
   // Lower guide contacts the inner vertical edge of the bottom flange: .46-.25/2=.335.
   for(const guideZ of [-.21,.21]){
    wheel(u,.102,.065,side*(.335-.102),-.025,guideZ,'y','lowerGuide');
    box(u,.17,.026,.075,metal,side*.28,.035,guideZ);
    mesh(u,new T.CylinderGeometry(.025,.025,.045,24),hub,side*.233,.032,guideZ);
    bolt(u,side*.233,.056,guideZ);
   }
   plate(u,[[0,0],[.085,0],[.085,.20],[.04,.24],[0,.24]],.045,side>0?.28:-.365,.10,-.12);
   // Two parallel sloping linear rails per side, fixed to the central assembly.
   // Low, machined mountain saddle, with its center raised and outer ends supported.
   const outline=side>0?[[.065,.365],[.385,.365],[.385,.400],[.095,.598],[.065,.598]]:[[-.385,.365],[-.065,.365],[-.065,.598],[-.095,.598],[-.385,.400]];
   // Solid saddle below the sloping rails, not two disconnected hollow side plates.
   plate(u,outline,.408,0,0,-.204);
   for(const zz of [-.195,.195]){
    for(const xx of [side*.115,side*.31])bolt(u,xx,.38,zz+(zz>0?.014:-.014),'z');
   }
   box(u,.035,.045,.46,metal,side*.345,.350,0);
   for(const zz of [-.195,.195]){
    box(u,.045,.020,.065,metal,side*.34,.326,zz);
    bolt(u,side*.36,.405,zz);
   }
   for(const zz of [-.16,.16]){
    beam(u,[side*.09,.5913,zz],[side*.44,.4223,zz],.055,.043,metal);
    beam(u,[side*.09,.6043,zz],[side*.44,.4353,zz],.018,.048,hub);
    // Parallel bearing tracks and dark center channel, rather than a single solid bar.
    for(const dz of [-.019,.019])beam(u,[side*.09,.6093,zz+dz],[side*.44,.4403,zz+dz],.009,.007,hub);
    beam(u,[side*.09,.6103,zz],[side*.44,.4413,zz],.005,.009,dark);
    for(let i=0;i<4;i++){const a=i/3;bolt(u,side*(.105+.24*a),.602-.16*a,zz)}

   }
   const carrier=new T.Group();u.add(carrier);carrier.userData.role="carrier";carrier.userData.side=side;carriers.push({group:carrier,side});
   // One long machined carrier supports both wheels, with a relieved center web.
   for(const xx of [-.048,.048])box(carrier,.025,.045,.48,metal,xx,-.055,0);
   for(const zz of [-.205,0,.205])box(carrier,.12,.045,.046,metal,0,-.055,zz);
   for(const zz of [-.145,.145])box(carrier,.12,.026,.112,metal,0,-.046,zz);
   box(carrier,.052,.035,.10,metal,0,-.058,0);
   for(const zz of [-.04,.04])bolt(carrier,0,-.036,zz);
   for(const zz of [-.145,.145]){box(carrier,.045,.030,.10,metal,0,-.038,zz);mesh(carrier,new T.CylinderGeometry(.022,.022,.082,24),hub,0,-.004,zz)}
   for(const zz of [-.145,.145]){
    box(carrier,.095,.055,.105,metal,0,-.022,zz);
    for(const xx of [-.030,.030])bolt(carrier,xx,-.038,zz-.036);
    wheel(carrier,.118,.090,0,.065,zz,'y','handWheel');
    for(const sideEdge of [-1,1]){
     plate(carrier,[[0,-.065],[.025,-.065],[.025,-.012],[0,-.035]],.012,sideEdge>0?.034:-.059,0,zz-.028);
    }
    const washer=mesh(carrier,new T.CylinderGeometry(.030,.030,.008,32),hub,0,-.045,zz);
    for(const xx of [-.031,.031])bolt(carrier,xx,-.048,zz+.035);
   }
   for(const zz of [-.145,.145]){
    const slider=box(carrier,.065,.058,.10,hub,0,-.088,zz);slider.rotation.z=side*Math.atan(.29/.14);
    for(const zoff of [-.039,.039]){const seal=box(carrier,.071,.06,.009,dark,0,-.088,zz+zoff);seal.rotation.z=side*Math.atan(.29/.14)}
    for(const xx of [-.038,.038])bolt(carrier,xx,-.027,zz);
   }
   // Limit sensor and cable gland, fixed alongside each mountain slide.
   for(const zz of [-.25,.25]){
    box(u,.033,.065,.025,dark,side*.30,.37,zz);
    box(u,.05,.012,.04,metal,side*.30,.332,zz);bolt(u,side*.30,.345,zz);
    cable(u,[[side*.30,.37,zz],[side*.27,.39,zz-.035],[side*.22,.36,-.27],[side*.10,.36,-.29]]);
   }
   for(const zz of [-.24,.24]){box(u,.055,.08,.055,metal,side*.34,.32,zz);bolt(u,side*.34,.37,zz)}
   // Cable loop on fixed support, without implying an unconfirmed transmission.
   const curve=new T.CatmullRomCurve3([new T.Vector3(side*.31,.28,-.24),new T.Vector3(side*.23,.35,-.30),new T.Vector3(side*.13,.34,-.27),new T.Vector3(side*.19,.29,-.20)]);
   mesh(u,new T.TubeGeometry(curve,16,.007,6,false),wire);
  }
  mesh(u,new T.CylinderGeometry(.10,.10,.15,24),metal,0,-.075,0);
  for(const yy of [-.014,-.13])mesh(u,new T.CylinderGeometry(.12,.12,.018,32),hub,0,yy,0);
  // Exterior of the bogie/body swivel connection; internal bearing layout is schematic.
  const pivotShell=new T.Shape();pivotShell.moveTo(-.105,-.095);pivotShell.lineTo(.105,-.095);pivotShell.lineTo(.12,-.075);pivotShell.lineTo(.12,.075);pivotShell.lineTo(.105,.095);pivotShell.lineTo(-.105,.095);pivotShell.lineTo(-.12,.075);pivotShell.lineTo(-.12,-.075);pivotShell.closePath();
  const housing=new T.ExtrudeGeometry(pivotShell,{depth:.11,bevelEnabled:true,bevelSize:.003,bevelThickness:.003,bevelSegments:2});housing.rotateX(Math.PI/2);mesh(u,housing,metal,0,-.035,0);
  for(const yy of [-.023,-.126]){
   mesh(u,new T.CylinderGeometry(.111,.111,.006,48),dark,0,yy,0);
   mesh(u,new T.CylinderGeometry(.123,.123,.009,48),hub,0,yy-.007,0);
  }
  for(let i=0;i<8;i++){const a=i*Math.PI/4;bolt(u,Math.cos(a)*.098,-.005,Math.sin(a)*.098)}
  // 回轉軸承以下（底座板、螺栓、補強三角板、往下接車廂的連接座）是固定在車身上的：台車轉彎時它不跟著轉。
  // 放在自己的 group（role 'bodyMount'），create() 之後用 mountYaw() 把它轉回車身的方向。
  const mg=new T.Group();mg.userData.role='bodyMount';u.add(mg);
  // Chamfered mounting plate, below the guide wheels rather than across their tires.
  const mount=new T.Shape();for(const [i,v]of [[-.21,-.225],[.21,-.225],[.225,-.21],[.225,.21],[.21,.225],[-.21,.225],[-.225,.21],[-.225,-.21]].entries())i?mount.lineTo(...v):mount.moveTo(...v);mount.closePath();
  const mountGeo=new T.ExtrudeGeometry(mount,{depth:.028,bevelEnabled:true,bevelSize:.004,bevelThickness:.003,bevelSegments:2});mountGeo.rotateX(-Math.PI/2);mesh(mg,mountGeo,metal,0,-.29115385,0);
  box(mg,.20,.018,.23,hub,0,-.25315385,0);
  for(const xx of [-.15,.15])for(const zz of [-.15,.15]){
   bolt(mg,xx,-.2585,zz);
   mesh(mg,new T.CylinderGeometry(.018,.018,.012,6),hub,xx,-.30215385,zz);
  }
  // 補強三角板（加強肋）：直角邊貼著中間的軸承座，斜邊往外、往下接到底座板（四片都朝外）
  [0,Math.PI/2,Math.PI,-Math.PI/2].forEach(a=>{
   const g=plate(mg,[[0,-.25315385],[.080,-.25315385],[0,-.083]],.016,0,0,0);g.geometry.translate(0,0,-.008);
   g.rotation.y=a;g.position.set(.10*Math.cos(a),0,-.10*Math.sin(a));
  });
  // Continuous load path: frame cross-member -> pivot -> plate -> neck -> yoke.
  box(u,.77,.045,.20,metal,0,.065,0);   // V26: 橫樑接到兩側框架（原本只有 .33 寬，回轉座整組懸空）
  mesh(u,new T.CylinderGeometry(.105,.105,.07,32),metal,0,.015,0);
  mesh(mg,new T.CylinderGeometry(.103,.103,.13115385,64),metal,0,-.200076925,0);
  box(mg,.25,0.20115385,.25,metal,0,-0.38623077,0);
  for(const xx of [-.16,.16])box(mg,.075,.14,.32,metal,xx,-0.48430770,0);
  for(const zz of [-.13,.13])box(mg,.395,.045,.075,metal,0,-0.54430770,zz);
  for(const xx of [-.16,.16])for(const zz of [-.10,.10])bolt(mg,xx,-0.44530770,zz);
  // Bundled harness follows the upper cross member with loops near the drive unit.
  for(let i=0;i<4;i++)cable(u,[[-.31,.39+i*.006,-.28],[-.18,.37+i*.006,-.29],[0,.375+i*.006,-.28],[.18,.37+i*.006,-.29],[.31,.39+i*.006,-.28]],.0035);
  for(const x of [-.24,.24])box(u,.013,.035,.027,dark,x,.38,-.28);
  // Small retainers keep the cable bundle attached to the cross member.
  for(const xx of [-.28,-.12,.12,.28]){
   box(u,.014,.037,.024,dark,xx,.426,.245);
   box(u,.035,.012,.031,metal,xx,.397,.245);
   bolt(u,xx,.407,.23);
  }
  for(const side of [-1,1]){
   const bearing=mesh(u,new T.CylinderGeometry(.056,.056,.022,40),hub,side*.32,.205+(.002/.52),0);bearing.rotation.z=Math.PI/2;
   box(u,.045,.13,.11,hub,side*.344,.209,0);   // V26: 軸承座板（原本螺栓懸空）
   for(const zz of [-.034,.034])for(const yy of [.175,.243])bolt(u,side*.368,yy,zz,'x');
   box(u,.015,.13,.085,hub,side*.37,.225,.20);
   for(const yy of [.18,.235,.29])bolt(u,side*.382,yy,.20,'x');
  }
  // End-on harness, looped service leads and pale identification sleeves.
  for(let i=0;i<3;i++)cable(u,[[-.31,.40+i*.006,.245],[-.21,.414+i*.006,.25],[0,.42+i*.006,.245],[.21,.414+i*.006,.25],[.31,.40+i*.006,.245]],.0035);
  for(const side of [-1,1]){
   cable(u,[[side*.30,.40,.245],[side*.22,.45,.27],[side*.18,.42,.29],[side*.20,.36,.28],[side*.27,.37,.25]],.005);
   const sleeve=mesh(u,new T.CylinderGeometry(.010,.010,.075,20),rubber,side*.24,.417,.25);sleeve.rotation.z=Math.PI/2;
   box(u,.024,.05,.024,dark,side*.32,.423,.245);
   plate(u,[[0,0],[.045,0],[.045,.065],[.017,.065],[.017,.025],[0,.025]],.018,side*.29,.375,.22);
  }
  cable(u,[[.13,.27,-.33],[.18,.20,-.37],[.15,.13,-.38],[.05,.12,-.37],[-.06,.15,-.32]],.012);

  // Photo reference detail: illustrative sector gears, linkage and electrical assembly.
  const pcbMat=material(0x247449,.12,.65), plugMat=material(0xe8e5d8,0,.7);
  const brass=material(0xb5a06a,.65,.4);
  for(const side of [-1,1]){
   // V26: 齒輪移到馬達前蓋（z .3425）的前面並抬高，換上手時不會再插進前蓋；輻板改成實物的三角形窗孔
   const pivot=new T.Group();pivot.position.set(side*.17,.37,.345);u.add(pivot);pivot.userData.role='sector';pivot.userData.side=side;
   const sh=new T.Shape(), R=.185, hubR=.05, a0=GEAR_A0,a1=GEAR_A1,N=24,ga=t=>side>0?t:Math.PI-t;
   for(let i=0;i<=N*4;i++){const a=a0+(a1-a0)*i/(N*4),rr=(i%4===1||i%4===2)?R:R-.012; i?sh.lineTo(rr*Math.cos(ga(a)),rr*Math.sin(ga(a))):sh.moveTo(rr*Math.cos(ga(a)),rr*Math.sin(ga(a)));}
   for(let i=24;i>=0;i--){const a=a0+(a1-a0)*i/24;sh.lineTo(hubR*Math.cos(ga(a)),hubR*Math.sin(ga(a)));}sh.closePath();
   for(let k=0;k<2;k++){const c=ga(a0+(a1-a0)*(k+.5)/2),w=.36,h=new T.Path();h.moveTo(.072*Math.cos(c),.072*Math.sin(c));
    for(let i=0;i<=8;i++){const a=c-w+2*w*i/8;h.lineTo(.150*Math.cos(a),.150*Math.sin(a));}h.closePath();sh.holes.push(h);}
   mesh(pivot,new T.ExtrudeGeometry(sh,{depth:.022,bevelEnabled:false,curveSegments:4}),hub,0,0,0);
   // 固定的齒輪軸：從減速機方板（z .27）伸出來，齒輪套在上面轉
   {const st=mesh(u,new T.CylinderGeometry(.02,.02,.08,20),metal,side*.17,.37,.307);st.rotation.x=Math.PI/2;}
   const axle=mesh(pivot,new T.CylinderGeometry(.037,.037,.036,32),hub,0,0,.011);axle.rotation.x=Math.PI/2;
  }
  // Square stepping motor on the exposed face; exact drivetrain is not established.
  // V26: 步進馬達（實物 PK264JDA）是銀灰色機身、四角斜切
  const stepGray=material(0x9aa1a6,.62,.34);
  const cham=(w,c)=>{const q=new T.Shape(),h=w/2;q.moveTo(-h+c,-h);q.lineTo(h-c,-h);q.lineTo(h,-h+c);q.lineTo(h,h-c);q.lineTo(h-c,h);q.lineTo(-h+c,h);q.lineTo(-h,h-c);q.lineTo(-h,-h+c);q.closePath();return q;};
  mesh(u,new T.ExtrudeGeometry(cham(.19,.022),{depth:.105,bevelEnabled:false}),stepGray,-.13,.23,.3775);
  mesh(u,new T.ExtrudeGeometry(cham(.205,.026),{depth:.025,bevelEnabled:false}),metal,-.13,.23,.4825);
  for(const x of [-.21,-.05])for(const y of [.15,.31])bolt(u,x,y,.471,'z');
  // 圓形貼紙：左紅右黑，下緣一條白底（型號欄）
  {const LR=.066,c=.036,zL=.5082;
   mesh(u,new T.CircleGeometry(LR,32,Math.PI/2,Math.PI),material(0xb3122a,.05,.55),-.13,.23,zL);
   mesh(u,new T.CircleGeometry(LR,32,-Math.PI/2,Math.PI),material(0x1f1f22,.05,.55),-.13,.23,zL);
   const bs=new T.Shape(),xw=Math.sqrt(LR*LR-c*c),aw=Math.asin(c/LR);bs.moveTo(-xw,-c);bs.lineTo(xw,-c);bs.absarc(0,0,LR,-aw,-Math.PI+aw,true);bs.closePath();
   mesh(u,new T.ShapeGeometry(bs,16),material(0xe9e6dc,0,.7),-.13,.23,zL+.0005);}
  box(u,.075,.028,.04,plugMat,-.13,.337,.49);
  box(u,.235,.19,.012,pcbMat,.17,.235,.43);
  for(const x of [.065,.275])for(const y of [.155,.315]){const post=mesh(u,new T.CylinderGeometry(.009,.009,.065,12),brass,x,y,.40);post.rotation.x=Math.PI/2;bolt(u,x,y,.446,'z');}
  box(u,.19,.033,.026,plugMat,.17,.30,.452);
  for(let j=0;j<4;j++){box(u,.042,.035,.026,plugMat,.09+j*.052,.19,.452);box(u,.027,.023,.015,dark,.09+j*.052,.23,.445);}
  const colors=[0x63a9d8,0xe6d34e,0x79a96a,0xd5a0b8,0xe6e6df,0x3066a5];
  for(let j=0;j<12;j++){const x=.09+j*.014;mesh(u,new T.TubeGeometry(new T.CatmullRomCurve3([[x,.30,.47],[x,.35,.49],[.31+j*.002,.36,.48],[.35,.29,.40]].map(a=>new T.Vector3(...a))),18,.003,6,false),material(colors[j%6],0,.7));}
  for(let j=0;j<8;j++){const x=.075+j*.027;mesh(u,new T.TubeGeometry(new T.CatmullRomCurve3([[x,.18,.47],[x,.13,.50],[.26,.10,.48],[.35,.17,.40]].map(a=>new T.Vector3(...a))),18,.004,6,false),material(colors[j%6],0,.7));}
  cable(u,[[.35,.29,.40],[.38,.35,.49],[.25,.39,.50],[-.04,.37,.49],[-.23,.39,.42]],.012);
  cable(u,[[.35,.17,.40],[.36,.10,.49],[.13,.08,.49],[-.26,.13,.44],[-.30,.27,.38]],.013);
  box(u,.075,.18,.0975,dark,-.36,.25,.31375);box(u,.10,.20,.022,metal,.38,.20,.31);   // V27: 左側深色盒往後接到框架立柱（原本懸空）
  box(u,.06,.12,.04,metal,.39,.22,.34);   // V27: 右側止擋墊片支架和側板之間的墊塊
  // V27: 電路板面的電子件安裝板：步進馬達、電路板、光纖放大器都鎖在這片板上，板子用三支支柱固定到框架立柱
  // V31: 整片安裝擋板從左側止擋板一路延伸到右側止擋板，步進馬達、主機板銅柱、DIN 軌、支柱都鎖在這片板上
  box(u,.71,.23,.008,metal,0,.235,.372);
  for(const x of [.03,.31])for(const y of [.13,.34])bolt(u,x,y,.381,'z');
  for(const x of [-.29,0,.29]){const sp=mesh(u,new T.CylinderGeometry(.012,.012,.103,16),metal,x,.14,.3165);sp.rotation.x=Math.PI/2;}
  box(u,.15,.02,.06,metal,-.325,.14,.40);   // 光纖放大器底下的 DIN 軌
  for(const y of [.14,.28])bolt(u,.41,y,.325,'z');
  // V9: photo-visible electronics, harness retainers and machined brackets.
  const black=material(0x25282b,.15,.48), ivory=material(0xe8e4d6,0,.65), red=material(0x850d19,.25,.23), steel=material(0xb7bec2,.75,.32);
  for(const x of [-.36,-.29]){
   box(u,.061,.205,.075,black,x,.235,.465);
   box(u,.055,.19,.009,dark,x,.235,.507);
   for(let k=0;k<5;k++)box(u,.042,.004,.012,metal,x,.15+k*.009,.513);
   box(u,.045,.025,.047,ivory,x,.35,.465);
   for(let k=0;k<2;k++)cable(u,[[x+k*.013-.007,.36,.465],[x+k*.013-.007,.40,.47],[-.20,.42,.50],[-.08,.38,.49]],.004);
  }
  // Motor face: recessed circular label with contrasting blocks, no invented serial number.
  for(const x of [-.20,-.06])for(const y of [.16,.30])bolt(u,x,y,.509,'z');
  // Side retaining plates and textured black pads.
  for(const side of [-1,1]){
   const x=side*.39;
   box(u,.084,.15,.022,steel,x,.22,.37);
   box(u,.075,.145,.018,black,x+side*.052,.22,.36);
   for(let i=0;i<8;i++)for(let j=0;j<5;j++)box(u,.006,.006,.004,dark,x+side*.052-.024+j*.012,.16+i*.016,.372);
   for(const y of [.17,.27])bolt(u,x,y,.386,'z');
   const pin=mesh(u,new T.CylinderGeometry(.009,.009,.065,20),steel,x,.148,.39);pin.rotation.z=Math.PI/2;
  }
  // Cable sleeves and ties follow the fixed harness, not the moving carriers.
  for(const [x,y,z] of [[-.21,.418,.497],[.03,.38,.49],[.27,.38,.49],[.27,.105,.48],[-.18,.12,.46]]){
   const sleeve=mesh(u,new T.CylinderGeometry(.016,.016,.026,16),ivory,x,y,z);sleeve.rotation.z=Math.PI/2;
   box(u,.012,.026,.025,black,x+.021,y,z);
  }
  for(let j=0;j<5;j++){box(u,.022,.009,.003,steel,.085+j*.035,.263,.439);}
  // V26: 馬達那一側的感測器橫桿（實物）：階梯狀鋁條，上面 4 顆 U 形光遮斷感測器偵測換手到位，線沿橫桿用束帶固定
  plate(u,[[-.34,.405],[.34,.405],[.34,.44],[.30,.46],[-.30,.46],[-.34,.44]],.008,0,0,-.302);
  for(const sx of [-1,1])box(u,.03,.03,.036,metal,sx*.17,.405,-.2815);
  // V31: 橫桿上的 4 顆 U 形光遮斷感測器先不畫（之後確認位置再補）
  for(const sx of [-1,1])bolt(u,sx*.18,.445,-.312,'z');
  cable(u,[[-.34,.42,-.322],[-.18,.414,-.326],[0,.416,-.326],[.18,.414,-.326],[.34,.42,-.322]],.0045);
  {const sleeveW=material(0xe8e4d6,0,.65);for(const x of [-.23,.04,.25]){const sl=mesh(u,new T.CylinderGeometry(.0075,.0075,.02,12),sleeveW,x,.415,-.326);sl.rotation.z=Math.PI/2;}
   for(const x of [-.12,.14,.31])box(u,.004,.016,.016,dark,x,.415,-.326);}
  return u;
 }

 // Cache geometry once. Merge fixed pieces by material while retaining independently animated assemblies.
 function mergePieces(root){
   root.updateMatrixWorld(true);const inverse=new T.Matrix4().copy(root.matrixWorld).invert(),groups=new Map(),remove=[];
   function collect(node){
     if(node!==root && node.userData.role)return;
     if(node.isMesh){const geo=(node.geometry.index?node.geometry.toNonIndexed():node.geometry.clone());
       geo.applyMatrix4(new T.Matrix4().multiplyMatrices(inverse,node.matrixWorld));
       if(!geo.attributes.normal)geo.computeVertexNormals();
       if(!groups.has(node.material))groups.set(node.material,[]);groups.get(node.material).push(geo);remove.push(node);
     }else node.children.forEach(collect);
   }
   collect(root);remove.forEach(m=>m.parent.remove(m));
   for(const [mat,geos] of groups){const pos=[],normal=[];for(const geo of geos){for(const v of geo.attributes.position.array)pos.push(v);for(const v of geo.attributes.normal.array)normal.push(v);geo.dispose();}
     const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));geo.setAttribute('normal',new T.Float32BufferAttribute(normal,3));geo.computeBoundingSphere();root.add(new T.Mesh(geo,mat));
   }
 }
 // 原型第一次用到才建（全廠模擬不用精細版，載入時不多花時間）
 let prototype=null;
 function getPrototype(){if(prototype)return prototype;prototype=unit(0);const moving=[];prototype.traverse(o=>{if(o.userData.role)moving.push(o)});
   moving.forEach(mergePieces);mergePieces(prototype);return prototype;}
 // inward：-1＝整組轉 180°（電控面朝向另一組走行部）。轉在 orientation 上，外面設 root.rotation 不會蓋掉它
 function create(ox=0, inward=1){const root=new T.Group(),orientation=new T.Group();root.userData.ox=ox;root.userData.k=inward<0?-1:1;root.add(orientation);
   orientation.rotation.y=Math.PI/2+(inward<0?Math.PI:0);orientation.scale.setScalar(OHT_TRAVEL.scale);orientation.position.y=OHT_TRAVEL.base;
   const model=getPrototype().clone(true);orientation.add(model);root.userData.carriers=[];root.userData.wheels=[];root.userData.lowerGuides=[];root.userData.handWheels=[];
   model.traverse(o=>{const r=o.userData.role;if(r==='bodyMount')root.userData.mount=o;if(r==='carrier')root.userData.carriers.push(o);if(r==='travelWheel')root.userData.wheels.push(o);if(r==='lowerGuide')root.userData.lowerGuides.push(o);
     if(r==='handWheel'){let c=o.parent;while(c&&c.userData.role!=='carrier')c=c.parent;o.userData.side=c?c.userData.side:1;root.userData.handWheels.push(o);}});
   setHand(root,1);return root;
 }
 function setHand(root,p){p=Math.max(0,Math.min(1,p));for(const c of root.userData.carriers)c.position.set(c.userData.side*(.42-.29*p),.52+.14*p,0);
 root.traverse(o=>{const side=o.userData.side;if(o.userData.role==='sector')o.rotation.z=side*(GEAR_ROT_DOWN+(GEAR_ROT_UP-GEAR_ROT_DOWN)*p);});
 }
 // 走過 dist 公尺：走行輪轉；下導輪貼著軌道下緣被帶著轉（左右兩邊方向相反）。
 // contact(side) 回傳那一側的換手輪現在有沒有碰到導軌，碰到才轉（轉的量從開始碰到算起）
 function roll(root,dist,contact){
   const k=root.userData.k||1;   // 轉 180° 的那組：本地的前後、左右都反過來，輪子轉向跟著反
   for(const w of root.userData.wheels)w.rotation.y=-k*dist/OHT_TRAVEL.wheelRadius;
   for(const w of root.userData.lowerGuides)w.rotation.y=k*w.userData.side*dist/(w.userData.r*OHT_TRAVEL.scale);
   for(const w of root.userData.handWheels){const on=contact&&contact(k*w.userData.side);
     if(on){if(w.userData.d0==null)w.userData.d0=dist-(w.userData.a||0)*w.userData.r*OHT_TRAVEL.scale;w.userData.a=(dist-w.userData.d0)/(w.userData.r*OHT_TRAVEL.scale);w.rotation.y=k*w.userData.side*w.userData.a;}
     else w.userData.d0=null;}
 }
 // 回轉軸承以下固定在車身上：rel＝車身方向減掉這組走行部的方向（走行部轉彎時，底座轉回去對齊車身）
 function mountYaw(root,rel){const m=root.userData.mount;if(m)m.rotation.y=rel;}
 function update(root,v,front){const state=front?v.hf:v.hr;let p=(state||v.hand)==='down'?0:1;
   const sw=v.handSw;if(sw && (sw.which==='both'||!sw.which||sw.which===(front?'f':'r'))){const u=1-Math.max(0,Math.min(1,sw.t/HAND_TIME));const to=sw.to==='up'?1:0;p=p+(to-p)*(u*u*(3-2*u));}
   setHand(root,p);roll(root,v.dist||0,null);
 }
 return {create,setHand,update,roll,mountYaw};
})();

// 精細版才加的車頂零件（座標是車廂本地；來源 OHT_Travel_Model_V31）：
//   集電器：工字形斷面，沿車頭方向擺在車頂上；光學模組：灰殼＋紅窗、套在 U 形鈑金罩裡，罩腳站在集電器頂面，
//   背面出線接到後面那組走行部的光纖放大器（接哪裡是推測）
//   drop：車廂比走行部低多少（教學 0.10；全廠的車廂沒有往下移 → 0，集電器改放在車頂板下面、壓扁一點才不會撞到側移固定節）
function travelRoofParts(g, { own = [], drop = .10 } = {}) {
  const T = THREE;
  const mk = (color, metalness, roughness) => { const m = new T.MeshStandardMaterial({ color, metalness, roughness }); own.push(m); return m; };
  const colM = mk(0x202327, .35, .43), gm = mk(0x8d9296, .25, .5), fm = mk(0x50565b, .2, .5), lm = mk(0x15171a, .4, .4), rm = mk(0x8b101b, .2, .22), sm = mk(0xb8bec3, .7, .35), cm = mk(0x3c4146, .1, .6);
  const L = .48, w = .23, n = .19, h = drop ? .085 : .058, t = drop ? .014 : .010, roofY = drop ? -.165 : -.239;
  const prof = new T.Shape(), pts = [[-w, 0], [w, 0], [w, t], [n, t], [n, h - t], [w, h - t], [w, h], [-w, h], [-w, h - t], [-n, h - t], [-n, t], [-w, t]];
  prof.moveTo(...pts[0]); pts.slice(1).forEach(q => prof.lineTo(...q)); prof.closePath();
  const cg = new T.ExtrudeGeometry(prof, { depth: L, bevelEnabled: false }); cg.rotateY(Math.PI / 2); cg.translate(-L / 2, roofY, 0); own.push(cg);
  g.add(new T.Mesh(cg, colM));
  const dy = drop;   // V31 裡光學模組的座標是以走行部為準、車廂往下 0.10，換成車廂本地要加回來
  const part = (geo, m, x, y, z) => { own.push(geo); const o = new T.Mesh(geo, m); o.position.set(x, y + dy, z); g.add(o); return o; };
  const bx = (a, b, c, m, x, y, z) => part(new T.BoxGeometry(a, b, c), m, x, y, z);
  bx(.13, .12, .10, gm, 0, .015, .16); bx(.112, .085, .012, fm, 0, .015, .215); bx(.09, .065, .006, rm, 0, .015, .2235); bx(.004, .065, .007, fm, 0, .015, .2237);
  part(new T.CylinderGeometry(.026, .026, .07, 24), lm, 0, -.08, .16); part(new T.CylinderGeometry(.03, .03, .022, 24), lm, 0, -.095, .16);
  bx(.142, .004, .11, sm, 0, .077, .16);
  for (const s of [-1, 1]) { bx(.004, .257, .11, sm, s * .069, -.0515, .16); bx(.03, .004, .11, sm, s * .082, -.178, .16); }
  part(new T.TubeGeometry(new T.CatmullRomCurve3([[-.03, .02, .10], [-.03, .02, .072], [-.07, .035, .075], [-.11, .065, .11], [-.145, .062, .148], [-.17, .06, .151]].map(q => new T.Vector3(q[0], q[1] + dy, q[2]))), 40, .006, 8, false), cm, 0, -dy, 0);
  part(new T.CylinderGeometry(.011, .011, .02, 16), lm, -.03, .02, .10).rotation.x = Math.PI / 2;
}
