import{a as e}from"./XRNNLIHG.js";var o="pointCloudVertex",t=`#if defined(POINTSIZE) && !defined(WEBGPU)
gl_PointSize=pointSize;
#endif
`;e.IncludesShadersStore[o]||(e.IncludesShadersStore[o]=t);var n={name:o,shader:t};export{n as a};
