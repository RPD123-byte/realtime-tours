// Simulated walking route used only by server CLI scripts (sim.ts, prewarm.ts).
import { bearing, distanceM, offset, type LatLng } from "@shared/geo";

export type Route = { name: string; points: (LatLng & { label?: string })[] };

export const COPENHAGEN_ROUTE: Route = {
  name: "Nørreport → Rosenborg → Round Tower → Strøget → Nyhavn",
  points: [
    { lat: 55.6818, lng: 12.5688, label: "Nørre Voldgade" },
    { lat: 55.6833, lng: 12.5716, label: "Nørreport St." },
    { lat: 55.6848, lng: 12.5745 },
    { lat: 55.6858, lng: 12.5773, label: "Rosenborg Castle" },
    { lat: 55.6843, lng: 12.5797, label: "King's Garden" },
    { lat: 55.6826, lng: 12.5785 },
    { lat: 55.6814, lng: 12.5757, label: "Round Tower" },
    { lat: 55.6797, lng: 12.5770 },
    { lat: 55.6786, lng: 12.5790, label: "Amagertorv" },
    { lat: 55.6795, lng: 12.5857, label: "Kongens Nytorv" },
    { lat: 55.6798, lng: 12.5905, label: "Nyhavn" },
    { lat: 55.6800, lng: 12.5935 },
  ],
};

export function routeLength(route: Route): number {
  let d = 0;
  for (let i = 1; i < route.points.length; i++) d += distanceM(route.points[i - 1], route.points[i]);
  return d;
}

/** Position `meters` along the route, with heading. */
export function pointAlong(route: Route, meters: number): { pos: LatLng; heading: number; done: boolean } {
  let left = meters;
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1];
    const b = route.points[i];
    const seg = distanceM(a, b);
    const hd = bearing(a, b);
    if (left <= seg) return { pos: offset(a, hd, left), heading: hd, done: false };
    left -= seg;
  }
  const n = route.points.length;
  return { pos: route.points[n - 1], heading: bearing(route.points[n - 2], route.points[n - 1]), done: true };
}
