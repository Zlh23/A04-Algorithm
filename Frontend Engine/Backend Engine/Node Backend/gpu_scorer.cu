extern "C" __global__ void score(const float* nd,const float* gm,const unsigned* ep,
 int nodes,int edges,unsigned seed,float sigma,float spacing,int pop,float cx,float cy,float targetW,float targetH,
 float* scores,unsigned char* valid) {
 int c=blockIdx.x*blockDim.x+threadIdx.x;if(c>=pop)return;
 float xs[512],ys[512]; if(nodes>512){scores[c]=0;valid[c]=0;return;}
 float left=1e30f,right=-1e30f,top=1e30f,bottom=-1e30f;bool ok=true;
 for(int n=0;n<nodes;n++){int o=n*4; float x=nd[o],y=nd[o+1];
  if(c){unsigned h=seed+c*747796405u+n*2891336453u+1u*277803737u; h=(h^(h>>16))*0x7feb352du; h=(h^(h>>15))*0x846ca68bu; h^=h>>16; float rx=float(h)/4294967295.f;
   h=seed+c*747796405u+n*2891336453u+2u*277803737u; h=(h^(h>>16))*0x7feb352du; h=(h^(h>>15))*0x846ca68bu; h^=h>>16; float ry=float(h)/4294967295.f;
   h=seed+c*747796405u+64u*2891336453u+3u*277803737u; h=(h^(h>>16))*0x7feb352du; h=(h^(h>>15))*0x846ca68bu; h^=h>>16; float sx=.45f+float(h)/4294967295.f*1.10f;
   h=seed+c*747796405u+64u*2891336453u+4u*277803737u; h=(h^(h>>16))*0x7feb352du; h=(h^(h>>15))*0x846ca68bu; h^=h>>16; float sy=.45f+float(h)/4294967295.f*1.10f;
   x=cx+(x-cx)*sx+(rx*2-1)*sigma;y=cy+(y-cy)*sy+(ry*2-1)*sigma;
  } xs[n]=x;ys[n]=y;left=fminf(left,x-nd[o+2]/2);right=fmaxf(right,x+nd[o+2]/2);top=fminf(top,y-nd[o+3]/2);bottom=fmaxf(bottom,y+nd[o+3]/2);
 }
 float penalty=0;
 for(int a=0;a<nodes;a++)for(int b=a+1;b<nodes;b++){float ox=nd[4*a+2]/2+nd[4*b+2]/2+2*spacing-fabsf(xs[a]-xs[b]);float oy=nd[4*a+3]/2+nd[4*b+3]/2+2*spacing-fabsf(ys[a]-ys[b]);if(ox>0&&oy>0){penalty+=fminf(ox,oy);ok=false;}}
 bool group=false;float gl=1e30f,gr=-1e30f,gt=1e30f,gb=-1e30f;
 for(int n=0;n<nodes;n++)if(gm[n]>.5f){group=true;gl=fminf(gl,xs[n]-nd[4*n+2]/2);gr=fmaxf(gr,xs[n]+nd[4*n+2]/2);gt=fminf(gt,ys[n]-nd[4*n+3]/2);gb=fmaxf(gb,ys[n]+nd[4*n+3]/2);}
 if(group)for(int n=0;n<nodes;n++)if(gm[n]<.5f){int o=4*n;if(xs[n]+nd[o+2]/2>gl-3*spacing&&xs[n]-nd[o+2]/2<gr+3*spacing&&ys[n]+nd[o+3]/2>gt-3*spacing-26&&ys[n]-nd[o+3]/2<gb+3*spacing)ok=false;}
 float len=0;int crosses=0;for(int e=0;e<edges;e++){unsigned a=ep[2*e],b=ep[2*e+1];len+=fabsf(xs[a]-xs[b])+fabsf(ys[a]-ys[b]);for(int q=e+1;q<edges;q++){unsigned d=ep[2*q],f=ep[2*q+1];if(a==d||a==f||b==d||b==f)continue;float o1=(xs[b]-xs[a])*(ys[d]-ys[a])-(ys[b]-ys[a])*(xs[d]-xs[a]);float o2=(xs[b]-xs[a])*(ys[f]-ys[a])-(ys[b]-ys[a])*(xs[f]-xs[a]);float o3=(xs[f]-xs[d])*(ys[a]-ys[d])-(ys[f]-ys[d])*(xs[a]-xs[d]);float o4=(xs[f]-xs[d])*(ys[b]-ys[d])-(ys[f]-ys[d])*(xs[b]-xs[d]);if(o1*o2<-.01f&&o3*o4<-.01f)crosses++;}}
 float w=fmaxf(1,right-left+2*spacing),h=fmaxf(1,bottom-top+2*spacing);scores[c]=ok?len/100000.f+.12f*w*h/(targetW*targetH)+fmaxf(1.f,fmaxf(w/targetW,h/targetH))-1+penalty*1200+crosses*.03f:1000;valid[c]=ok;
}
