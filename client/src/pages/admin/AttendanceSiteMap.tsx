import { useEffect, useRef, useState } from "react";
import { circleMarker, map as createMap, tileLayer, type Map as LeafletMap } from "leaflet";
import "leaflet/dist/leaflet.css";

export type SitePoint = { latitude: number; longitude: number };

const fallbackCenter: SitePoint = { latitude: 24.7136, longitude: 46.6753 };

export default function AttendanceSiteMap({ initial, center, english, onChoose, onCancel }: {
  initial?: SitePoint;
  center?: SitePoint;
  english: boolean;
  onChoose: (point: SitePoint) => void;
  onCancel: () => void;
}) {
  const label = (ar: string, en: string) => english ? en : ar;
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const [selected, setSelected] = useState<SitePoint | undefined>(initial);
  const [tilesUnavailable, setTilesUnavailable] = useState(false);
  const [startingView] = useState(() => ({ point: initial ?? center ?? fallbackCenter, zoom: initial ? 16 : 11 }));

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const map = createMap(element, { scrollWheelZoom: false })
      .setView([startingView.point.latitude, startingView.point.longitude], startingView.zoom);
    mapRef.current = map;
    map.attributionControl.setPrefix(false);
    const tiles = tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>',
      maxZoom: 19,
    });
    tiles.on("tileerror", () => setTilesUnavailable(true));
    tiles.on("tileload", () => setTilesUnavailable(false));
    tiles.addTo(map);
    map.on("click", ({ latlng }) => {
      const point = latlng.wrap();
      setSelected({ latitude: point.lat, longitude: point.lng });
    });
    const frame = requestAnimationFrame(() => {
      map.invalidateSize({ pan: false });
      element.scrollIntoView({ block: "nearest" });
      element.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      tiles.off();
      map.remove();
      mapRef.current = null;
    };
  }, [startingView]);

  useEffect(() => {
    if (!initial) return;
    setSelected(initial);
    const map = mapRef.current;
    if (map) map.setView([initial.latitude, initial.longitude], Math.max(map.getZoom(), 16), { animate: false });
  }, [initial?.latitude, initial?.longitude]);

  useEffect(() => {
    if (!selected || !mapRef.current) return;
    const pin = circleMarker([selected.latitude, selected.longitude], {
      radius: 9, color: "#fff", weight: 3, fillColor: "#07524f", fillOpacity: 1,
      interactive: false,
    }).addTo(mapRef.current);
    return () => { pin.remove(); };
  }, [selected]);

  return <div className="wide">
    <p>{label("كبّر الخريطة وحدد مدخل المصنع. يمكنك أيضًا تحريك الخريطة واختيار مركزها.",
      "Zoom in and select the factory entrance, or move the map and choose its center.")}</p>
    <div ref={container} data-testid="attendance-site-map" dir="ltr" tabIndex={0}
      onKeyDown={event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        const point = mapRef.current?.getCenter().wrap();
        if (point) setSelected({ latitude: point.lat, longitude: point.lng });
      }}
      aria-label={label("خريطة اختيار موقع الحضور", "Attendance site map")}
      style={{ height: "min(48vh, 420px)", minHeight: 240, isolation: "isolate" }} />
    {tilesUnavailable && <p role="status">{label("تعذّر تحميل أجزاء من الخريطة. تحقق من اتصال الإنترنت.",
      "Some map tiles could not load. Check your internet connection.")}</p>}
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
      <button type="button" className="btn" onClick={() => {
        const point = mapRef.current?.getCenter().wrap();
        if (point) setSelected({ latitude: point.lat, longitude: point.lng });
      }}>{label("اختيار مركز الخريطة", "Select map center")}</button>
      <button type="button" className="btn btn-primary" disabled={!selected}
        onClick={() => { if (selected) onChoose(selected); }}>{label("اختيار النقطة للمسودة", "Use point in draft")}</button>
      <button type="button" className="btn" onClick={onCancel}>{label("إلغاء", "Cancel")}</button>
    </div>
  </div>;
}
