"""Direction-aware extraction of accessories carried on straps."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import numpy as np

try:
    from .constants import CELL_H, CELL_W, binary_close, connected_components, dilate_4, dilate_8, rgb_to_hsl_numpy, to_rgba_array
    from .regions import _fill_enclosed_holes, accessory_roi_mask, extract_accessory_cell
except ImportError:  # pragma: no cover - direct CLI invocation
    from constants import (  # type: ignore
        CELL_H, CELL_W, binary_close, connected_components, dilate_4, dilate_8, rgb_to_hsl_numpy, to_rgba_array,
    )
    from regions import _fill_enclosed_holes, accessory_roi_mask, extract_accessory_cell  # type: ignore


def _components(mask: np.ndarray) -> List[np.ndarray]:
    labels, sizes = connected_components(mask, connectivity=8)
    return [labels == k for k in sorted(range(1, len(sizes)), key=lambda k: -int(sizes[k]))]


def _largest(mask: np.ndarray) -> np.ndarray:
    components = _components(mask)
    return components[0] if components else np.zeros_like(mask, dtype=bool)


def _output(reg: np.ndarray, mask: np.ndarray) -> np.ndarray:
    out = np.zeros_like(reg)
    out[mask] = reg[mask]
    return out


def extract_camera_cell(
    reg_cell: np.ndarray,
    base_cell: np.ndarray,
    region: Dict[str, Any],
    row: int,
    *,
    roi_mask: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Extract a chest camera and its straps, or only the strap on back views.

    The back strap is detected by its lighter tan color against the hair or neck.
    """
    reg=to_rgba_array(reg_cell)
    base=to_rgba_array(base_cell)
    h,s,l=rgb_to_hsl_numpy(reg[...,:3])
    yy,xx=np.indices((CELL_H,CELL_W))
    n=int(region["neckY"]);w=int(region["waistY"])
    alpha=reg[...,3]>96
    rgb=reg[...,:3].astype(float);brgb=base[...,:3].astype(float)
    dist=np.linalg.norm(rgb-brgb,axis=-1)
    blue=(h>165)&(h<270)&(s>.16)&(l>.25)
    if row>=2:
        roi=accessory_roi_mask(region,"neck")
        if roi_mask is not None:roi &= roi_mask
        # Back view: horizontal tan strap across hair or the back of the neck.
        band=alpha&(yy>=n-3)&(yy<=n+19)&(xx>=29)&(xx<=67)
        tan=band&(h>=15)&(h<=45)&(s>.25)&(l>.30)
        score=np.zeros((CELL_H,CELL_W),np.float32)
        for y in range(CELL_H):
            for x in range(CELL_W):
                if not tan[y,x]:continue
                neighbors=[l[max(0,min(CELL_H-1,y+dy)),x] for dy in (-3,-2,2,3)]
                contrast=l[y,x]-float(np.mean(neighbors))
                score[y,x]=max(-1,min(3,contrast*12)) + (.5 if dist[y,x]>50 else 0)

        # Search for a shallow horizontal strap.
        best=None
        for cy in range(n-1,n+18):
            for slope in np.linspace(-.18,.18,7):
                for length in (9,12,15,18):
                    for cx in range(43,54,2):
                        xs=np.arange(cx-length//2,cx+length//2+1)
                        ys=np.rint(cy+slope*(xs-cx)).astype(int)
                        vals=score[ys,xs]
                        sc=float(np.sum(vals-.35))
                        if best is None or sc>best[0]:best=(sc,cy,slope,cx,length)
        _,cy,slope,cx,length=best
        mask=np.zeros_like(alpha)
        # extend dynamically left and right following evidence
        def collect(direction):
            x=cx
            gap=0
            while 26<=x<=70:
                y=int(round(cy+slope*(x-cx)))
                options=[]
                for dy in (-1,0,1):
                    if 0<=y+dy<CELL_H and tan[y+dy,x]:
                        options.append((score[y+dy,x]-abs(dy)*.25,y+dy))
                if options and max(options)[0]>.15:
                    _,by=max(options)
                    mask[by,x]=True
                    for yy2 in (by-1,by+1):
                        if 0<=yy2<CELL_H and score[yy2,x]>.65:
                            mask[yy2,x]=True
                    gap=0
                else:
                    gap+=1
                    if gap>=3:break
                x+=direction
        collect(-1);collect(1)
        outline=dilate_4(mask)&~mask&alpha&roi&(l<.28)&(dist>45)
        return _output(reg,(mask|outline)&roi)
    roi=(yy>=n-1)&(yy<w+2)
    if roi_mask is not None:roi &= roi_mask
    dark=alpha&roi&(yy>=n+8)&(l<.34)
    density=np.zeros_like(l)
    p=np.pad(dark.astype(float),2)
    for dy in range(5):
        for dx in range(5):
            density+=p[dy:dy+CELL_H,dx:dx+CELL_W]
    core=_largest(dark&(density>=13))
    if not core.any():return np.zeros_like(reg)
    ys,xs=np.where(core)
    x0,x1=int(xs.min()),int(xs.max());y0,y1=int(ys.min()),int(ys.max())
    silver=(s<.16)&((rgb.max(axis=-1)-rgb.min(axis=-1))<=28)&alpha&(rgb.max(axis=-1)>65)
    # The dark core can cover only part of the casing beside the silver lenses.
    # Extend it with neighboring silver pixels before setting the camera bounds.
    lens=roi&silver&(l>.28)&(l<.82)&(dist>55)&(yy>=n+12)
    extent=core.copy()
    lens_closed=binary_close(lens,connectivity=8,iterations=1)&roi
    for _ in range(3):
        for component in _components(lens_closed):
            if component.sum()>=6 and np.any(dilate_8(extent,2)&component):
                extent |= component
    ey,ex=np.where(extent)
    top=min(y0,int(ey.min()))
    bottom=max(y1,int(ey.max()))
    near=(xx>=min(x0,int(ex.min()))-12)&(xx<=max(x1,int(ex.max()))+12)&(yy>=top-3)&(yy<=bottom+3)
    body=_largest((near&alpha&~blue&((l<.36)|silver)&(dist>35))|core)
    body=_fill_enclosed_holes(binary_close(body,connectivity=8,iterations=1)&near)&alpha&near
    body |= core

    by,bx=np.where(body)
    if not len(bx):return np.zeros_like(reg)
    x0,x1=int(np.percentile(bx,1)),int(np.percentile(bx,99))
    # Determine lid from broad rows.
    counts=body.sum(axis=1)
    broad=np.where(counts>=max(5,.55*np.max(counts)))[0]
    y0,y1=int(broad.min()),int(broad.max())

    # Remove white shirt below the camera where it touches the bottom.
    for y in range(max(y0,y1-2),min(CELL_H,y1+3)):
        for x in range(CELL_W):
            if body[y,x] and l[y,x]>.66 and s[y,x]>.12:
                body[y,x]=False

    body &= (yy>=y0)&(yy<=y1)
    body=_largest(_fill_enclosed_holes(body)&alpha)
    # Drop narrow protrusions beside the camera without eroding its corners.
    for y in range(y0,y1+1):
        xs_y=np.where(body[y])[0]
        if len(xs_y)<2:continue
        for x in (int(xs_y[0]),int(xs_y[-1])):
            neighbors=sum(int(body[yy2,xx2]) for yy2 in range(max(0,y-1),min(CELL_H,y+2))
                for xx2 in range(max(0,x-1),min(CELL_W,x+2)) if (yy2,xx2)!=(y,x))
            if neighbors<=2:
                body[y,x]=False

    # Fit each strap independently from the neck to an upper corner of the camera.
    warm=rgb[...,0]>=rgb[...,2]+5
    evidence=np.zeros((CELL_H,CELL_W),np.float32)
    usable=alpha&warm&~blue&(l<.70)
    evidence[usable]=np.clip(dist[usable]/100.,0.,1.8)-.15
    evidence[alpha&(l>.73)]=-1.2

    # Use the upper half of the camera to determine attachment positions.
    upperbody=body&(yy>=y0)&(yy<=y0+5)
    _,ux=np.where(upperbody)
    left=int(ux.min()) if len(ux) else x0
    right=int(ux.max()) if len(ux) else x1

    straps=np.zeros_like(alpha)
    for edge in (left+1,right-1):
        best=None
        for attach in range(edge-3,edge+4):
            for neckx in range(edge-8,edge+9):
                ys2=np.arange(n+4,y0)
                ts=(ys2-n)/max(1,y0-n)
                xs2=np.rint(neckx+(attach-neckx)*ts).astype(int)
                xs2=np.clip(xs2,1,CELL_W-2)
                score=float(np.sum(.75*evidence[ys2,xs2]+.25*np.maximum(evidence[ys2,xs2-1],evidence[ys2,xs2+1])))
                score-=abs(attach-edge)*.2
                if best is None or score>best[0]:
                    best=(score,attach,neckx)
        _,attach,neckx=best
        for y in range(n+1,y0+2):
            t=(y-n)/max(1,y0-n)
            pos=neckx+(attach-neckx)*t
            for x in range(max(0,int(np.floor(pos-2))),min(CELL_W,int(np.ceil(pos+2))+1)):
                dd=abs(x-pos)
                if y<n+3 and dist[y,x]<80:continue
                if not alpha[y,x] or l[y,x]>=.72:continue
                # Include antialiased strap edges, which blend into the blue shirt.
                blended=blue[y,x] and dd<=.85 and dist[y,x]>=65 and rgb[y,x,0] > brgb[y,x,0]+20
                if dd<=1.25 and ((not blue[y,x] and (warm[y,x] or l[y,x]<.3)) or blended):
                    straps[y,x]=True
    body=_fill_enclosed_holes(body)&alpha
    return _output(reg,(body|straps)&roi)


def extract_ukulele_cell(
    reg_cell: np.ndarray,
    base_cell: np.ndarray,
    region: Dict[str, Any],
    row: int,
    *,
    roi_mask: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Keep the headstock and diagonal strap in front, and the full instrument behind.

    Both views are accessory overlays, so the back instrument covers any equipped top.
    """
    reg=to_rgba_array(reg_cell)
    base=to_rgba_array(base_cell)
    h,s,l=rgb_to_hsl_numpy(reg[...,:3])
    yy,xx=np.indices((CELL_H,CELL_W))
    n=int(region["neckY"]);w=int(region["waistY"])
    alpha=reg[...,3]>96
    rgb=reg[...,:3].astype(float);brgb=base[...,:3].astype(float)
    dist=np.linalg.norm(rgb-brgb,axis=-1)
    blue=(h>165)&(h<270)&(s>.16)&(l>.25) 
    # Ukulele spans the headstock beside the head and the body over the back.
    roi=accessory_roi_mask(region,"shoulder")
    if roi_mask is not None:roi &= roi_mask
    d=extract_accessory_cell(reg,base,roi_mask=roi)[...,3]>0
    cream=(l>.74)&(s<.7)
    # Remove clothing colors that connect the instrument to redraw artifacts.
    clothing=blue|cream
    if row>=2:
        m=d&~clothing
        cs=_components(m)
        mask=cs[0].copy() if cs else np.zeros_like(alpha)
        # Include nearby headstock pixels extending beyond the silhouette.
        added=alpha&(base[...,3]<=64)&roi&(yy<n+12)
        for c in _components(added):
            if c.sum()>=15 and np.any(dilate_8(mask,3)&c):
                mask|=c
        mask=_fill_enclosed_holes(mask)&(reg[...,3]>32)&roi
        return _output(reg,mask)

    added=alpha&(base[...,3]<=64)&roi&(yy<n+12)
    head=_largest(added)
    head |= dilate_8(head,2)&d&~clothing&(yy<=n+12)
    head=_largest(head&(dilate_8(_largest(added),2)))

    m=d&~clothing&~head
    # Front strap is dark walnut.
    m &= (l<.48)&(reg[...,0].astype(int)+6>=reg[...,2].astype(int))
    m &= yy>=n-3
    cs=_components(m)
    strap=np.zeros_like(alpha)
    candidates=[]
    for c in cs:
        cy,cx=np.where(c)
        height=int(cy.max()-cy.min()+1)
        if height>=5 and c.sum()>=10:
            candidates.append(c)
    if candidates:
        main=candidates[0]
        strap=main.copy()
        # Fit a line to the main strap and retain other segments on the same diagonal.
        my,mx=np.where(main)
        slope,intercept=np.polyfit(my.astype(float),mx.astype(float),1)
        for c in candidates[1:]:
            cy,cx=np.where(c)
            if np.mean(np.abs(cx-(slope*cy+intercept)))<=2.5 and cy.min()<=my.max()+12:
                strap|=c
        # Bridge small gaps in the strap with generated dark pixels.
        bridged=binary_close(strap,connectivity=8,iterations=2)&alpha
        line=np.abs(xx-(slope*yy+intercept))<=2.5
        strap |= bridged&line&(l<.48)&~clothing&(dist>=25)
    return _output(reg,(head|strap)&roi)
