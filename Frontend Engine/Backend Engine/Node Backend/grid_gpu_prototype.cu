#define NN 8
#define EE 10
#define PP 12
#define OO 14

struct Path { int n; float p[PP][2]; };
struct Score { float value; int crossings; int bends; float length; int counts[EE]; int choice[EE]; float routes[EE][PP][2]; };
struct Trace {
  int meta[18];
  float scores[6];
  int edgeChoice[EE][3];
  int stateChoice[EE];
  int proposedChoice[EE];
  int optionValid[EE][OO];
  int optionCross[EE][OO];
  int optionBends[EE][OO];
  float optionLength[EE][OO];
  float points[EE][PP][2];
};

__device__ void push(Path* a, float x, float y) {
  if (a->n && fabsf(a->p[a->n-1][0]-x)<0.001f && fabsf(a->p[a->n-1][1]-y)<0.001f) return;
  if (a->n < PP) { a->p[a->n][0]=x; a->p[a->n][1]=y; ++a->n; }
}
__device__ unsigned rnd(unsigned* s) { *s = *s * 1664525u + 1013904223u; return *s; }
__device__ float unit(unsigned* s) { return float(rnd(s)>>8) / 16777215.0f; }
__device__ int bends(const Path& p) {
  int result=0, last=-1;
  for(int i=1;i<p.n;i++){int dir=fabsf(p.p[i][1]-p.p[i-1][1])<0.001f?0:1;if(last>=0&&dir!=last)result++;last=dir;}
  return result;
}
__device__ float length(const Path& p) { float v=0;for(int i=1;i<p.n;i++)v+=fabsf(p.p[i][0]-p.p[i-1][0])+fabsf(p.p[i][1]-p.p[i-1][1]);return v; }
__device__ bool hits(float x1,float y1,float x2,float y2,float cx,float cy,float w,float h) {
  float l=cx-w*.5f,r=cx+w*.5f,t=cy-h*.5f,b=cy+h*.5f;
  if(fabsf(y1-y2)<.001f){if(y1<=t+.001f||y1>=b-.001f)return false;return fminf(fmaxf(x1,x2),r)-fmaxf(fminf(x1,x2),l)>.001f;}
  if(fabsf(x1-x2)<.001f){if(x1<=l+.001f||x1>=r-.001f)return false;return fminf(fmaxf(y1,y2),b)-fmaxf(fminf(y1,y2),t)>.001f;}
  return true;
}
__device__ bool conflict(float ax,float ay,float bx,float by,float cx,float cy,float dx,float dy) {
  bool ah=fabsf(ay-by)<.001f,bh=fabsf(cy-dy)<.001f;
  if(ah&&!bh){return cx>=fminf(ax,bx)-.001f&&cx<=fmaxf(ax,bx)+.001f&&ay>=fminf(cy,dy)-.001f&&ay<=fmaxf(cy,dy)+.001f;}
  if(!ah&&bh)return conflict(cx,cy,dx,dy,ax,ay,bx,by);
  if(ah&&bh&&fabsf(ay-cy)<.001f)return fminf(fmaxf(ax,bx),fmaxf(cx,dx))-fmaxf(fminf(ax,bx),fminf(cx,dx))>1.f;
  if(!ah&&!bh&&fabsf(ax-cx)<.001f)return fminf(fmaxf(ay,by),fmaxf(cy,dy))-fmaxf(fminf(ay,by),fminf(cy,dy))>1.f;
  return false;
}
__device__ int routePairContacts(const Path& a,const Path& b) {
  float px[PP*PP],py[PP*PP],ofixed[PP*PP],olo[PP*PP],ohi[PP*PP];int pc=0,oc=0;
  for(int i=1;i<a.n;i++)for(int j=1;j<b.n;j++){
    float ax=a.p[i-1][0],ay=a.p[i-1][1],bx=a.p[i][0],by=a.p[i][1];
    float cx=b.p[j-1][0],cy=b.p[j-1][1],dx=b.p[j][0],dy=b.p[j][1];
    bool ah=fabsf(ay-by)<.001f,bh=fabsf(cy-dy)<.001f;
    if(ah&&bh&&fabsf(ay-cy)<.001f){float lo=fmaxf(fminf(ax,bx),fminf(cx,dx)),hi=fminf(fmaxf(ax,bx),fmaxf(cx,dx));if(hi-lo>.001f){bool seen=false;for(int k=0;k<oc;k++)if(fabsf(ofixed[k]-ay)<.001f&&fabsf(olo[k]-lo)<.001f&&fabsf(ohi[k]-hi)<.001f)seen=true;if(!seen){ofixed[oc]=ay;olo[oc]=lo;ohi[oc++]=hi;}}else if(hi>=lo-.001f){float x=(lo+hi)*.5f;bool seen=false;for(int k=0;k<pc;k++)if(fabsf(px[k]-x)<.001f&&fabsf(py[k]-ay)<.001f)seen=true;if(!seen){px[pc]=x;py[pc++]=ay;}}}
    else if(!ah&&!bh&&fabsf(ax-cx)<.001f){float lo=fmaxf(fminf(ay,by),fminf(cy,dy)),hi=fminf(fmaxf(ay,by),fmaxf(cy,dy));if(hi-lo>.001f){bool seen=false;for(int k=0;k<oc;k++)if(fabsf(ofixed[k]-ax)<.001f&&fabsf(olo[k]-lo)<.001f&&fabsf(ohi[k]-hi)<.001f)seen=true;if(!seen){ofixed[oc]=ax;olo[oc]=lo;ohi[oc++]=hi;}}else if(hi>=lo-.001f){float y=(lo+hi)*.5f;bool seen=false;for(int k=0;k<pc;k++)if(fabsf(px[k]-ax)<.001f&&fabsf(py[k]-y)<.001f)seen=true;if(!seen){px[pc]=ax;py[pc++]=y;}}}
    else if(ah!=bh){float hx1=ah?ax:cx,hy=ah?ay:cy,hx2=ah?bx:dx,vy1=ah?cy:ay,vx=ah?cx:ax,vy2=ah?dy:by;float x=vx,y=hy;if(x>=fminf(hx1,hx2)-.001f&&x<=fmaxf(hx1,hx2)+.001f&&y>=fminf(vy1,vy2)-.001f&&y<=fmaxf(vy1,vy2)+.001f){bool seen=false;for(int k=0;k<pc;k++)if(fabsf(px[k]-x)<.001f&&fabsf(py[k]-y)<.001f)seen=true;if(!seen){px[pc]=x;py[pc++]=y;}}}
  }
  return pc+oc;
}

__device__ void clearTrace(Trace* trace) {
  if(!trace)return;
  for(int e=0;e<EE;e++){
    trace->edgeChoice[e][0]=-1;trace->edgeChoice[e][1]=0;trace->edgeChoice[e][2]=0;
    trace->stateChoice[e]=-1;trace->proposedChoice[e]=-1;
    for(int o=0;o<OO;o++){trace->optionValid[e][o]=0;trace->optionCross[e][o]=0;trace->optionBends[e][o]=0;trace->optionLength[e][o]=0.f;}
    for(int p=0;p<PP;p++){trace->points[e][p][0]=0.f;trace->points[e][p][1]=0.f;}
  }
}

__device__ int groupBoundaryContacts(const Path& p,float l,float t,float r,float b) {
  float seenX[PP*2],seenY[PP*2];int count=0;
  for(int i=1;i<p.n;i++){
    float x1=p.p[i-1][0],y1=p.p[i-1][1],x2=p.p[i][0],y2=p.p[i][1];
    if(fabsf(y1-y2)<.001f&&y1>t+.001f&&y1<b-.001f){
      if(l>=fminf(x1,x2)-.001f&&l<=fmaxf(x1,x2)+.001f){seenX[count]=l;seenY[count++]=y1;}
      if(r>=fminf(x1,x2)-.001f&&r<=fmaxf(x1,x2)+.001f){seenX[count]=r;seenY[count++]=y1;}
    } else if(fabsf(x1-x2)<.001f&&x1>l+.001f&&x1<r-.001f){
      if(t>=fminf(y1,y2)-.001f&&t<=fmaxf(y1,y2)+.001f){seenX[count]=x1;seenY[count++]=t;}
      if(b>=fminf(y1,y2)-.001f&&b<=fmaxf(y1,y2)+.001f){seenX[count]=x1;seenY[count++]=b;}
    }
  }
  int unique=0;for(int i=0;i<count;i++){bool found=false;for(int j=0;j<i;j++)if(fabsf(seenX[i]-seenX[j])<.001f&&fabsf(seenY[i]-seenY[j])<.001f)found=true;if(!found)unique++;}return unique;
}

__device__ Path routeOption(int option,float ax,float ay,float bx,float by,float ol,float oright,float ot,float ob,float gl,float gr,float gt,float gb) {
  Path p; p.n=0;push(&p,ax,ay);
  if(option==0){push(&p,bx,ay);push(&p,bx,by);}
  else if(option==1){push(&p,ax,by);push(&p,bx,by);}
  else if(option==2){push(&p,ax,ot);push(&p,bx,ot);push(&p,bx,by);}
  else if(option==3){push(&p,ax,ob);push(&p,bx,ob);push(&p,bx,by);}
  else if(option==4){push(&p,ol,ay);push(&p,ol,by);push(&p,bx,by);}
  else if(option==5){push(&p,oright,ay);push(&p,oright,by);push(&p,bx,by);}
  else if(option==6){float x=gl-8.f;push(&p,x,ay);push(&p,x,by);push(&p,bx,by);}
  else if(option==7){float x=gr+8.f;push(&p,x,ay);push(&p,x,by);push(&p,bx,by);}
  else if(option==8){float y=gt-8.f;push(&p,ax,y);push(&p,bx,y);push(&p,bx,by);}
  else if(option==9){float y=gb+8.f;push(&p,ax,y);push(&p,bx,y);push(&p,bx,by);}
  else if(option==10){float x=gl+8.f;push(&p,x,ay);push(&p,x,by);push(&p,bx,by);}
  else if(option==11){float x=gr-8.f;push(&p,x,ay);push(&p,x,by);push(&p,bx,by);}
  else if(option==12){float y=gt+8.f;push(&p,ax,y);push(&p,bx,y);push(&p,bx,by);}
  else {float y=gb-8.f;push(&p,ax,y);push(&p,bx,y);push(&p,bx,by);}
  return p;
}

__device__ Score evaluate(const float* dims,const float* edge,const int* groupMembers,int* cell,int nodes,int edges,int groupCount,
 float ox,float oy,float sx,float sy,float pitch,float stub,const int* requestedChoice,int* resolvedChoice,Trace* trace) {
  clearTrace(trace);
  Score out;out.value=1.e20f;out.crossings=0;out.bends=0;out.length=0;
  float center[NN][2],left=1.e20f,right=-1.e20f,top=1.e20f,bottom=-1.e20f;
  for(int n=0;n<nodes;n++){
    center[n][0]=ox+cell[n*2]*sx;center[n][1]=oy+cell[n*2+1]*sy;
    left=fminf(left,center[n][0]-dims[n*2]*.5f);right=fmaxf(right,center[n][0]+dims[n*2]*.5f);
    top=fminf(top,center[n][1]-dims[n*2+1]*.5f);bottom=fmaxf(bottom,center[n][1]+dims[n*2+1]*.5f);
    for(int j=0;j<n;j++)if(fabsf(center[n][0]-center[j][0])<(dims[n*2]+dims[j*2])*.5f&&fabsf(center[n][1]-center[j][1])<(dims[n*2+1]+dims[j*2+1])*.5f){out.value=1.e20f;return out;}
  }
  float gl=1.e20f,gr=-1.e20f,gt=1.e20f,gb=-1.e20f;bool hasGroup=false;
  if(groupCount>0)for(int n=0;n<nodes;n++)if(groupMembers[n]>=0){hasGroup=true;gl=fminf(gl,center[n][0]-dims[n*2]*.5f);gr=fmaxf(gr,center[n][0]+dims[n*2]*.5f);gt=fminf(gt,center[n][1]-dims[n*2+1]*.5f);gb=fmaxf(gb,center[n][1]+dims[n*2+1]*.5f);}
  if(hasGroup){gl-=16.f;gr+=16.f;gt-=40.f;gb+=16.f;for(int n=0;n<nodes;n++)if(groupMembers[n]<0){float l=center[n][0]-dims[n*2]*.5f,r=center[n][0]+dims[n*2]*.5f,t=center[n][1]-dims[n*2+1]*.5f,b=center[n][1]+dims[n*2+1]*.5f;if(l<gr+8.f&&r>gl-8.f&&t<gb+8.f&&b>gt-8.f){out.value=1.e20f;return out;}}}
  float ol=floorf((left-pitch)/pitch)*pitch,orr=ceilf((right+pitch)/pitch)*pitch;
  float ot=floorf((top-pitch)/pitch)*pitch,ob=ceilf((bottom+pitch)/pitch)*pitch;
  Path chosen[EE];
  for(int e=0;e<edges;e++){
    const float* d=edge+e*8;int a=int(d[0]),b=int(d[1]);
    float x1=center[a][0]+d[2],y1=center[a][1]+d[3],x2=center[b][0]+d[4],y2=center[b][1]+d[5];
    float aExit=x1+d[6]*stub,bExit=x2+d[7]*stub;
    float agx=d[6]>0?ceilf(aExit/pitch)*pitch:floorf(aExit/pitch)*pitch;
    float bgx=d[7]>0?ceilf(bExit/pitch)*pitch:floorf(bExit/pitch)*pitch;
    float agy=roundf(y1/pitch)*pitch,bgy=roundf(y2/pitch)*pitch;
    float best=1.e20f;Path bestPath;bestPath.n=0;int bestCross=0,bestOption=-1;
    int aIn=hasGroup&&groupMembers[a]>=0,bIn=hasGroup&&groupMembers[b]>=0;
    for(int option=0;option<(hasGroup?14:6);option++){
      if(aIn&&bIn&&option<10)continue;
      if(!aIn&&!bIn&&option>=10)continue;
      Path core=routeOption(option,agx,agy,bgx,bgy,ol,orr,ot,ob,gl,gr,gt,gb),p;p.n=0;
      push(&p,x1,y1);push(&p,aExit,y1);push(&p,agx,y1);push(&p,agx,agy);
      for(int k=1;k<core.n;k++)push(&p,core.p[k][0],core.p[k][1]);
      push(&p,bgx,y2);push(&p,bExit,y2);push(&p,x2,y2);
      bool blocked=false;
      for(int k=1;k<p.n&&!blocked;k++)for(int n=0;n<nodes;n++)if(hits(p.p[k-1][0],p.p[k-1][1],p.p[k][0],p.p[k][1],center[n][0],center[n][1],dims[n*2],dims[n*2+1])){blocked=true;break;}
      if(!blocked&&hasGroup){int expected=(groupMembers[a]>=0)!=(groupMembers[b]>=0)?1:0;if(groupBoundaryContacts(p,gl,gt,gr,gb)!=expected)blocked=true;}
      if(blocked)continue;
      int cross=0;
      for(int prior=0;prior<e;prior++)cross+=routePairContacts(p,chosen[prior]);
      int optionBendCount=bends(p);float optionLengthValue=length(p);float cost=cross*1.e6f+optionBendCount*100.f+optionLengthValue;
      if(trace&&option<OO){trace->optionValid[e][option]=1;trace->optionCross[e][option]=cross;trace->optionBends[e][option]=optionBendCount;trace->optionLength[e][option]=optionLengthValue;}
      if(requestedChoice&&requestedChoice[e]>=0&&option!=requestedChoice[e])continue;
      if(cost<best){best=cost;bestPath=p;bestCross=cross;bestOption=option;if(trace&&option<OO)trace->edgeChoice[e][0]=option;}
    }
    if(bestPath.n<2){out.value=1.e19f;return out;}
    chosen[e]=bestPath;out.counts[e]=bestPath.n;out.choice[e]=bestOption;if(resolvedChoice)resolvedChoice[e]=bestOption;out.crossings+=bestCross;out.bends+=bends(bestPath);out.length+=length(bestPath);
    if(trace){trace->edgeChoice[e][1]=0;for(int o=0;o<OO;o++)trace->edgeChoice[e][1]+=trace->optionValid[e][o];trace->edgeChoice[e][2]=bestPath.n;}
    for(int k=0;k<bestPath.n;k++){out.routes[e][k][0]=bestPath.p[k][0];out.routes[e][k][1]=bestPath.p[k][1];}
    if(trace)for(int k=0;k<bestPath.n;k++){trace->points[e][k][0]=bestPath.p[k][0];trace->points[e][k][1]=bestPath.p[k][1];}
  }
  out.value=out.crossings*1.e6f+out.bends*100.f+out.length;return out;
}

__device__ Path scorePath(const Score& score,int edge) {
  Path p;p.n=score.counts[edge];for(int i=0;i<p.n;i++){p.p[i][0]=score.routes[edge][i][0];p.p[i][1]=score.routes[edge][i][1];}return p;
}
__device__ unsigned conflictComponent(const Score& score,int edges,int seed) {
  unsigned mask=1u<<seed,front=mask;
  while(front){unsigned next=0;for(int a=0;a<edges;a++)if(front&(1u<<a)){Path pa=scorePath(score,a);for(int b=0;b<edges;b++)if(!(mask&(1u<<b))&&routePairContacts(pa,scorePath(score,b))>0)next|=1u<<b;}mask|=next;front=next;}
  return mask;
}

extern "C" __global__ void search(const float* dims,const float* edge,const int* initial,const int* groupMembers,
 int nodes,int edges,int groupCount,int gridW,int gridH,float ox,float oy,float sx,float sy,float pitch,float stub,
 unsigned seed,int iterations,int chains,int chainOffset,float tempStart,float* scores,int* cellsOut,
 int* crossingsOut,int* bendsOut,float* lengthsOut,int* countsOut,float* routesOut,int* choicesOut,int* chainStats,float* chainFloats,Trace* trace,int traceChain) {
  int chain=blockIdx.x*blockDim.x+threadIdx.x;if(chain>=chains)return;
  int globalChain=chainOffset+chain;unsigned rng=seed^((unsigned)(globalChain+1)*0x9e3779b9u);int cell[NN*2];
  for(int i=0;i<nodes*2;i++)cell[i]=initial[i];
  Trace* activeTrace=(trace&&globalChain==traceChain)?trace:nullptr;
  int choice[EE],resolved[EE];for(int e=0;e<edges;e++)choice[e]=-1;
  Score current=evaluate(dims,edge,groupMembers,cell,nodes,edges,groupCount,ox,oy,sx,sy,pitch,stub,choice,resolved,nullptr);for(int e=0;e<edges;e++)choice[e]=current.choice[e];
  Score best=current;int bestCell[NN*2];int bestChoice[EE];
  for(int i=0;i<nodes*2;i++)bestCell[i]=cell[i];
  for(int e=0;e<edges;e++)bestChoice[e]=choice[e];
  int acceptedCount=0,invalidCount=0,bestUpdateCount=0,uphillAccepted=0,outsideCount=0,nodeMoves=0,edgeMoves=0,groupMoves=0,edgeAccepted=0,groupAccepted=0;
  for(int step=0;step<iterations;step++){
    unsigned rngBefore=rng;unsigned ra=rnd(&rng),rb=rnd(&rng),rc=rnd(&rng);int moveType=step%3;
    int priorChoice[EE];for(int e=0;e<edges;e++)priorChoice[e]=choice[e];
    int node=int(ra%unsigned(nodes)),axis=int(rb&1u),dir=(rc&1u)?1:-1,edgeIndex=int(ra%unsigned(edges)),option=int(rb%OO);unsigned groupMask=0;
    int slot=node*2+axis,old=cell[slot],limit=axis==0?gridW:gridH,next=old+dir;bool outside=false;
    if(moveType==0){nodeMoves++;outside=next<0||next>=limit;}
    else if(moveType==1){edgeMoves++;old=choice[edgeIndex];next=option;}
    else {groupMoves++;groupMask=conflictComponent(current,edges,edgeIndex);old=int(choice[edgeIndex]);next=-1;}
    float before=current.value,temp=tempStart*(1.f-float(step)/float(iterations))+1.f,draw=-1.f;
    Score proposal;proposal.value=1.e20f;proposal.crossings=0;proposal.bends=0;proposal.length=0.f;int proposalChoice[EE];for(int e=0;e<edges;e++)proposalChoice[e]=choice[e];
    Trace* stepTrace=activeTrace?&activeTrace[step]:nullptr;clearTrace(stepTrace);
    if(stepTrace)for(int e=0;e<edges;e++)stepTrace->stateChoice[e]=choice[e];
    if(moveType==0&&!outside)cell[slot]=next;
    else if(moveType==1)proposalChoice[edgeIndex]=option;
    else if(moveType==2)for(int e=0;e<edges;e++)if(groupMask&(1u<<e))proposalChoice[e]=-1;
    if(!outside){proposal=evaluate(dims,edge,groupMembers,cell,nodes,edges,groupCount,ox,oy,sx,sy,pitch,stub,proposalChoice,resolved,stepTrace);if(proposal.value<1.e18f)for(int e=0;e<edges;e++)proposalChoice[e]=proposal.choice[e];}
    float delta=proposal.value-before;bool accepted=false;
    if(!outside&&proposal.value<1.e18f){if(delta<=0.f)accepted=true;else{draw=unit(&rng);accepted=draw<expf(-delta/temp);if(accepted)uphillAccepted++;}}
    else if(!outside)invalidCount++;else outsideCount++;
    if(accepted){current=proposal;for(int e=0;e<edges;e++)choice[e]=proposalChoice[e];acceptedCount++;if(moveType==1)edgeAccepted++;if(moveType==2)groupAccepted++;}else if(moveType==0&&!outside)cell[slot]=old;
    bool bestUpdated=current.value<best.value;
    if(bestUpdated){best=current;for(int i=0;i<nodes*2;i++)bestCell[i]=cell[i];for(int e=0;e<edges;e++)bestChoice[e]=choice[e];bestUpdateCount++;}
    if(activeTrace){Trace* t=&activeTrace[step];t->meta[0]=step;t->meta[1]=globalChain;t->meta[2]=moveType;t->meta[3]=moveType==0?node:edgeIndex;t->meta[4]=axis;t->meta[5]=dir;t->meta[6]=old;t->meta[7]=next;t->meta[8]=accepted?1:0;t->meta[9]=outside?1:(proposal.value<1.e18f?0:1);t->meta[10]=accepted?0:(!outside?1:0);t->meta[11]=bestUpdated?1:0;t->meta[12]=(int)rngBefore;t->meta[13]=(int)rng;t->meta[14]=moveType==1?option:-1;t->meta[15]=(int)groupMask;t->meta[16]=groupAccepted;t->meta[17]=step;
      for(int e=0;e<edges;e++){t->stateChoice[e]=priorChoice[e];t->proposedChoice[e]=proposal.value<1.e18f?proposal.choice[e]:-1;}
      t->scores[0]=temp;t->scores[1]=before;t->scores[2]=proposal.value;t->scores[3]=current.value;t->scores[4]=best.value;t->scores[5]=draw;}
  }
  if(chainStats){int* stats=chainStats+globalChain*14;stats[0]=iterations;stats[1]=acceptedCount;stats[2]=invalidCount;stats[3]=outsideCount;stats[4]=bestUpdateCount;stats[5]=uphillAccepted;stats[6]=current.crossings;stats[7]=current.bends;stats[8]=best.crossings;stats[9]=best.bends;stats[10]=nodeMoves;stats[11]=edgeMoves;stats[12]=groupMoves;stats[13]=edgeAccepted+groupAccepted;}
  if(chainFloats){float* summary=chainFloats+globalChain*4;summary[0]=current.value;summary[1]=current.length;summary[2]=best.value;summary[3]=best.length;}
  scores[chain]=best.value;crossingsOut[chain]=best.crossings;bendsOut[chain]=best.bends;lengthsOut[chain]=best.length;
  for(int i=0;i<nodes*2;i++)cellsOut[chain*NN*2+i]=bestCell[i];
  for(int e=0;e<edges;e++){
    // Best route assignment is emitted with the best placement, not the terminal state.
    countsOut[chain*EE+e]=best.counts[e];
    choicesOut[chain*EE+e]=best.choice[e];
    for(int p=0;p<PP;p++){int out=chain*EE*PP*2+e*PP*2+p*2;routesOut[out]=p<best.counts[e]?best.routes[e][p][0]:0.f;routesOut[out+1]=p<best.counts[e]?best.routes[e][p][1]:0.f;}
  }
}

extern "C" __global__ void reduceBest(const float* scores,const int* cells,const int* crossings,
 const int* bendsIn,const float* lengths,const int* counts,const float* routes,const int* choices,
 int nodes,int edges,int chains,float ox,float oy,float sx,float sy,float* outScore,float* centers,
 int* outCrossings,int* outBends,float* outLength,int* outCounts,float* outRoutes,int* outChoices,int* outBestChain) {
  if(blockIdx.x||threadIdx.x)return;
  int best=0;for(int c=1;c<chains;c++)if(scores[c]<scores[best])best=c;
  *outScore=scores[best];*outCrossings=crossings[best];*outBends=bendsIn[best];*outLength=lengths[best];*outBestChain=best;
  for(int n=0;n<nodes;n++){centers[n*2]=ox+cells[best*NN*2+n*2]*sx;centers[n*2+1]=oy+cells[best*NN*2+n*2+1]*sy;}
  for(int e=0;e<edges;e++){outCounts[e]=counts[best*EE+e];outChoices[e]=choices[best*EE+e];for(int p=0;p<PP*2;p++)outRoutes[e*PP*2+p]=routes[best*EE*PP*2+e*PP*2+p];}
}

// Deterministic test-only GPU route move. The host supplies a diagnosed assignment
// as a proposal; route construction, exact objective and downhill acceptance stay here.
extern "C" __global__ void routeMoveProbe(const float* dims,const float* edge,const int* groupMembers,const int* cells,
 const int* baselineChoice,const int* proposedChoice,int nodes,int edges,int groupCount,float ox,float oy,float sx,float sy,
 float pitch,float stub,float* metrics,int* chosenOut,int* countsOut,float* routesOut) {
  if(blockIdx.x||threadIdx.x)return;
  int cell[NN*2];for(int i=0;i<nodes*2;i++)cell[i]=cells[i];int resolvedBase[EE],resolvedProposal[EE];
  Score base=evaluate(dims,edge,groupMembers,cell,nodes,edges,groupCount,ox,oy,sx,sy,pitch,stub,baselineChoice,resolvedBase,nullptr);
  Score proposal=evaluate(dims,edge,groupMembers,cell,nodes,edges,groupCount,ox,oy,sx,sy,pitch,stub,proposedChoice,resolvedProposal,nullptr);
  bool accepted=proposal.value<1.e18f&&proposal.value<base.value;
  metrics[0]=base.value;metrics[1]=float(base.crossings);metrics[2]=float(base.bends);metrics[3]=base.length;
  metrics[4]=proposal.value;metrics[5]=float(proposal.crossings);metrics[6]=float(proposal.bends);metrics[7]=proposal.length;metrics[8]=accepted?1.f:0.f;metrics[9]=proposal.value<1.e18f?1.f:0.f;
  for(int e=0;e<edges;e++){
    chosenOut[e]=accepted?proposal.choice[e]:base.choice[e];int count=accepted?proposal.counts[e]:base.counts[e];countsOut[e]=count;
    for(int p=0;p<PP;p++)for(int xy=0;xy<2;xy++)routesOut[e*PP*2+p*2+xy]=p<count?(accepted?proposal.routes[e][p][xy]:base.routes[e][p][xy]):0.f;
  }
}
