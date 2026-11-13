import type { GuidePlace } from "../../shared/types";
import { leafletCss, leafletJs } from "../vendor/leaflet";

export function mapDocument(places: Pick<GuidePlace, "id" | "name" | "lat" | "lng">[], accent: string, you: { lat: number; lng: number } | null) {
  const data = JSON.stringify({ places: places.map(({ id, name, lat, lng }) => ({ id, name, lat, lng })), accent, you }).replace(/</g, "\\u003c");
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"><style>${leafletCss}
  html,body,#map{height:100%;margin:0;background:#faf8f4}.pin{border:2px solid white;border-radius:50%;display:grid;place-items:center;color:white;font:600 14px system-ui;box-shadow:0 2px 6px #0003}.leaflet-tooltip{font:600 12px system-ui;border:0;background:#fffD;box-shadow:none}.leaflet-control-attribution{font-size:10px}
  </style></head><body><div id="map" role="application" aria-label="Nearby places map"></div><script>${leafletJs}</script><script>
  const data=${data};
  const map=L.map('map',{zoomControl:false,scrollWheelZoom:false}).setView([55.6858,12.5773],16);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(map);
  const points=[];
  data.places.forEach((p,i)=>{
    points.push([p.lat,p.lng]);
    const node=document.createElement('div');node.className='pin';node.style.backgroundColor=data.accent;node.style.width='30px';node.style.height='30px';node.textContent=String(i+1);
    const label=document.createElement('span');label.textContent=p.name;
    const marker=L.marker([p.lat,p.lng],{title:p.name,icon:L.divIcon({html:node,iconSize:[34,34],iconAnchor:[17,17],className:''})}).addTo(map);
    marker.bindTooltip(label,{permanent:i<4,direction:'bottom',offset:[0,17]});
    marker.on('click',()=>window.ReactNativeWebView?.postMessage(JSON.stringify({id:p.id})));
  });
  let youMarker;
  window.updateYou=function(p){
    if(!p){if(youMarker){map.removeLayer(youMarker);youMarker=null;}return;}
    if(!points.length)map.setView([p.lat,p.lng],16);
    if(youMarker)youMarker.setLatLng([p.lat,p.lng]);
    else youMarker=L.circleMarker([p.lat,p.lng],{radius:7,color:'#fff',weight:3,fillColor:'#0a84ff',fillOpacity:1}).addTo(map);
  };
  window.updateYou(data.you);
  if(data.you)points.push([data.you.lat,data.you.lng]);
  if(points.length)map.fitBounds(points,{padding:[40,45],maxZoom:17});
  </script></body></html>`;
}
