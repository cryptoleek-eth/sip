/**
 * [INPUT]: video_stage_runtime 只传入要求全图的镜号和本地素材路径。
 * [OUTPUT]: 返回按镜更新的 img 取景校正函数。没有全图指令时返回 null。
 * [POS]: 在作者定位镜头后、首帧解码前应用取景。切到其他镜头时撤销校正。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
targets => {
  const urls = new Map();
  for(const [key,paths] of Object.entries(targets)){
    const local = new Set(paths.map(p=>new URL(p,document.baseURI).href));
    urls.set(Number(key),local);
  }
  if(!urls.size) return null;
  const protectedImages = new Set();
  // 解码前图片的固有高度是零。先应用取景，防止画面先放大一帧再缩回。
  const eligible = (img,active) => active?.has(img.src) &&
    [img.clientWidth,img.clientHeight].every(n => n>=32 || (n===0 && !img.complete));
  return index => {
    const active = urls.get(index);
    for(const img of protectedImages) {
      if(img.isConnected && eligible(img,active)) continue;
      img.removeAttribute('data-sip-frame');
      img.style.removeProperty('--sip-frame-x');
      img.style.removeProperty('--sip-frame-y');
      protectedImages.delete(img);
    }
    if(!active) return;
    for(const img of document.images) {
      if(!eligible(img,active)) continue;
      // 保留透明预载和背景纹理。只调整屏幕中实际承载原图的元素。
      const style=getComputedStyle(img);
      if(style.visibility==='hidden'||style.display==='none')continue;
      if(!protectedImages.has(img)){
        img.setAttribute('data-sip-frame','');
        protectedImages.add(img);
      }
      const m=new DOMMatrixReadOnly(style.transform==='none' ? undefined : style.transform);
      // 为简单推近留出边距，避免最后一帧再裁掉文字。旋转、平移按原稿保留。
      const pad=(scale,size)=> Math.max(0,(1-1/Math.max(1,scale))*size/2);
      for(const [axis,v] of [['x',pad(m.a,img.clientWidth)],['y',pad(m.d,img.clientHeight)]]) {
        const key='--sip-frame-'+axis;
        const amount=v.toFixed(2)+'px';
        if (img.style.getPropertyValue(key)!==amount)img.style.setProperty(key,amount);
      }
    }
  };
}
