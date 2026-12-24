import{a as e}from"./XRNNLIHG.js";var r="mainUVVaryingDeclaration",t=`#ifdef MAINUV{X}
varying vec2 vMainUV{X};
#endif
`;e.IncludesShadersStore[r]||(e.IncludesShadersStore[r]=t);var i={name:r,shader:t};var a="logDepthDeclaration",n=`#ifdef LOGARITHMICDEPTH
uniform float logarithmicDepthConstant;varying float vFragmentDepth;
#endif
`;e.IncludesShadersStore[a]||(e.IncludesShadersStore[a]=n);var d={name:a,shader:n};export{i as a,d as b};
