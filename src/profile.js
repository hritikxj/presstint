// Build the same two interpolation grids used by the bundled paper presets.
CMYK.makeProfile = async function (library, wasmBinary, bytes) {
  const signature = i => String.fromCharCode(...bytes.subarray(i,i+4));
  if (bytes.length < 132 || bytes.length > 12*1024*1024 || signature(36)!=='acsp' ||
      signature(12)!=='prtr' || signature(16)!=='CMYK' ||
      new DataView(bytes.buffer,bytes.byteOffset).getUint32(0)!==bytes.length)
    throw Error('Choose a CMYK printer profile (.icc or .icm) up to 12 MB.');
  const l = library, cms = await l.instantiate({wasmBinary, locateFile: () => 'lcms.wasm'});
  const handles = [], transforms = [];
  const check = (list,id) => {
    if (!id) throw Error('This profile does not support two-way colour conversion.');
    list.push(id); return id;
  };
  function grid(n, channels) {
    const a = new Uint8Array(n**channels * channels);
    for (let i=0; i<a.length; i++) a[i] = Math.round(Math.floor(i/channels/n**(channels-1-i%channels))%n*255/(n-1));
    return a;
  }
  try {
    const printer = check(handles,cms.cmsOpenProfileFromMem(bytes,bytes.length));
    const srgb = check(handles,cms.cmsCreate_sRGBProfile()), lab = check(handles,cms.cmsCreateLab4Profile());
    const forward = check(transforms,cms.cmsCreateTransform(srgb,l.TYPE_RGB_8,printer,l.TYPE_CMYK_8,1,l.cmsFLAGS_BLACKPOINTCOMPENSATION));
    const reverse = check(transforms,cms.cmsCreateTransform(printer,l.TYPE_CMYK_8,lab,l.TYPE_Lab_16,1,0));
    const rgb2cmyk = cms.cmsDoTransform(forward,grid(33,3),33**3);
    const values = cms.cmsDoTransform(reverse,grid(17,4),17**4);
    const cmyk2lab = Int16Array.from(values,(v,i)=>Math.round(i%3 ? (v/257-128)*100 : v*10000/65535));
    const grey = cms.cmsDoTransform(forward,Uint8Array.from({length:768},(_,i)=>Math.floor(i/3)),256);
    const neutral = cms.cmsDoTransform(reverse,grey,256);
    const black = cms.cmsDoTransform(reverse,Uint8Array.from({length:1024},(_,i)=>i%4===3 ? i>>2 : 0),256);
    for (let v=0;v<256;v++) {
      const target = neutral[3*v];
      if (target < black[765]) continue;
      let k=0;
      for (let j=1;j<256;j++) if (Math.abs(black[j*3]-target)<Math.abs(black[k*3]-target)) k=j;
      grey.set([0,0,0,k],v*4);
    }
    let tac=0;
    for(let i=0;i<rgb2cmyk.length;i+=4) tac=Math.max(tac,rgb2cmyk[i]+rgb2cmyk[i+1]+rgb2cmyk[i+2]+rgb2cmyk[i+3]);
    if (!tac || black[0]<=black[765]) throw Error('The profile contains unusable colour data.');
    return {id:'custom',label:'Custom',info:'Custom CMYK printer profile',condition:'Custom',rgbGrid:33,cmykGrid:17,rgb2cmyk,cmyk2lab,grey,tac};
  } finally {
    transforms.forEach(t=>cms.cmsDeleteTransform(t));
    handles.forEach(h=>cms.cmsCloseProfile(h));
  }
};
