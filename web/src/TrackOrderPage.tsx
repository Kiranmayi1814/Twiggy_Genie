import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ArrowLeft, CheckCircle2, Clock, LocateFixed, MapPin, Navigation } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiFetch, type Order } from './api';

const STAGES: Array<{ key: string; label: string; desc: string }> = [
  { key: 'PLACED', label: 'Order Placed', desc: 'Order received by Twiggy' },
  { key: 'ACCEPTED', label: 'Order Accepted', desc: 'Restaurant confirmed your order' },
  { key: 'PREPARING', label: 'Preparing', desc: 'Chef is preparing your food' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for Delivery', desc: 'Delivery partner is on the way' },
  { key: 'DELIVERED', label: 'Delivered', desc: 'Order delivered' },
];

interface Props {
  order: Order;
  token: string;
  onBack: () => void;
  onOrderUpdated: (order: Order) => void;
}

export default function TrackOrderPage({
  order,
  token,
  onBack,
  onOrderUpdated,
}: Props) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const destMarkerRef = useRef<L.CircleMarker | null>(null);
  const userGpsMarkerRef = useRef<L.CircleMarker | null>(null);
  const driverMarkerRef = useRef<L.CircleMarker | null>(null);
  const routeLineRef = useRef<L.Polyline | null>(null);
  const gpsWatchIdRef = useRef<number | null>(null);

  const [routeInfo, setRouteInfo] = useState<{
    distanceKm: number | null;
    durationMin: number | null;
    source: 'osrm' | 'fallback';
    loading: boolean;
    error: string | null;
  }>({
    distanceKm: order.distance_km ?? null,
    durationMin: order.eta_minutes,
    source: 'fallback',
    loading: false,
    error: null,
  });

  const [gpsActive, setGpsActive] = useState(false);
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [showDetailsModal, setShowDetailsModal] = useState(false);

  const drawRoute = (restLat: number, restLng: number, targetLat: number, targetLng: number) => {
    if (!mapRef.current) return;
    setRouteInfo((prev) => ({ ...prev, loading: true, error: null }));
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${restLng},${restLat};${targetLng},${targetLat}?overview=full&geometries=geojson`;

    fetch(osrmUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`OSRM HTTP ${r.status}`);
        return r.json();
      })
      .then((data: { routes?: Array<{ distance: number; duration: number; geometry: { coordinates: [number, number][] } }> }) => {
        const route = data.routes?.[0];
        if (!route || !mapRef.current) throw new Error('No OSRM route');
        if (routeLineRef.current) {
          routeLineRef.current.remove();
        }
        const latLngs: [number, number][] = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        routeLineRef.current = L.polyline(latLngs, { color: '#fc8019', weight: 4, opacity: 0.85 }).addTo(mapRef.current);
        setRouteInfo({
          distanceKm: Math.round((route.distance / 1000) * 10) / 10,
          durationMin: Math.max(5, Math.round(route.duration / 60)),
          source: 'osrm',
          loading: false,
          error: null,
        });
      })
      .catch(() => {
        if (mapRef.current) {
          if (routeLineRef.current) {
            routeLineRef.current.remove();
          }
          routeLineRef.current = L.polyline(
            [
              [restLat, restLng],
              [targetLat, targetLng],
            ],
            { color: '#fc8019', weight: 3, dashArray: '6 6' }
          ).addTo(mapRef.current);
        }
        setRouteInfo({
          distanceKm: order.distance_km ?? null,
          durationMin: order.eta_minutes,
          source: 'fallback',
          loading: false,
          error: 'OSRM routing unavailable; showing direct route & Haversine ETA.',
        });
      });
  };

  // Initialize Leaflet + OpenStreetMap + OSRM Route (100% Free, Zero API Keys)
  useEffect(() => {
    if (!mapContainerRef.current) return;
    const restLat = order.restaurant_lat ?? 12.9716;
    const restLng = order.restaurant_lng ?? 77.5946;
    const destLat = order.delivery_lat ?? restLat + 0.02;
    const destLng = order.delivery_lng ?? restLng + 0.02;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
      driverMarkerRef.current = null;
      destMarkerRef.current = null;
      userGpsMarkerRef.current = null;
      routeLineRef.current = null;
    }

    const map = L.map(mapContainerRef.current).setView([restLat, restLng], 13);
    mapRef.current = map;

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const restMarker = L.circleMarker([restLat, restLng], {
      radius: 9,
      color: '#e65100',
      fillColor: '#fc8019',
      fillOpacity: 1,
      weight: 2,
    })
      .addTo(map)
      .bindPopup(`<b>Restaurant:</b> ${order.restaurant_name}`);

    const destMarker = L.circleMarker([destLat, destLng], {
      radius: 9,
      color: '#166534',
      fillColor: '#22c55e',
      fillOpacity: 1,
      weight: 2,
    })
      .addTo(map)
      .bindPopup(`<b>Delivery:</b> ${order.delivery_address}`);
    destMarkerRef.current = destMarker;

    const bounds = L.latLngBounds([restMarker.getLatLng(), destMarker.getLatLng()]);
    map.fitBounds(bounds, { padding: [40, 40] });

    drawRoute(restLat, restLng, destLat, destLng);

    return () => {
      if (gpsWatchIdRef.current !== null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(gpsWatchIdRef.current);
        gpsWatchIdRef.current = null;
      }
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        driverMarkerRef.current = null;
        destMarkerRef.current = null;
        userGpsMarkerRef.current = null;
        routeLineRef.current = null;
      }
    };
  }, [order.id]);

  // Smoothly update delivery partner marker when SSE pushes driver_lat / driver_lng
  useEffect(() => {
    if (!mapRef.current || !order.driver_lat || !order.driver_lng) return;
    const pos: [number, number] = [order.driver_lat, order.driver_lng];
    if (driverMarkerRef.current) {
      driverMarkerRef.current.setLatLng(pos);
    } else {
      driverMarkerRef.current = L.circleMarker(pos, {
        radius: 10,
        color: '#1d4ed8',
        fillColor: '#3b82f6',
        fillOpacity: 1,
        weight: 2,
      })
        .addTo(mapRef.current)
        .bindPopup(
          order.driver_location_mode === 'gps'
            ? '<b>Delivery Partner (Real GPS)</b>'
            : '<b>Delivery Partner (Simulated Demo)</b>'
        );
    }
  }, [order.driver_lat, order.driver_lng, order.driver_location_mode]);

  // Automatically advance simulated delivery partner along the route while OUT_FOR_DELIVERY
  useEffect(() => {
    if (order.status !== 'OUT_FOR_DELIVERY') return;
    const timer = setInterval(async () => {
      try {
        const updated = await apiFetch<Order>(`/api/orders/${order.id}/simulate-driver`, token, {
          method: 'POST',
        });
        onOrderUpdated(updated);
      } catch {
        // ignore transient polling error
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [order.id, order.status, token, onOrderUpdated]);

  const toggleLiveCustomerGps = () => {
    if (gpsActive && gpsWatchIdRef.current !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      gpsWatchIdRef.current = null;
      setGpsActive(false);
      setGpsStatus('Live GPS paused. Showing saved delivery address.');
      return;
    }
    if (!('geolocation' in navigator)) {
      setGpsStatus('Browser Geolocation is not supported. Enter your address manually in Profile.');
      return;
    }
    setGpsActive(true);
    setGpsStatus('Starting live GPS tracking...');
    gpsWatchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setGpsCoords({ lat, lng });
        setGpsStatus(`Live Customer GPS: (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
        if (mapRef.current) {
          if (userGpsMarkerRef.current) {
            userGpsMarkerRef.current.setLatLng([lat, lng]);
          } else {
            userGpsMarkerRef.current = L.circleMarker([lat, lng], {
              radius: 9,
              color: '#7c3aed',
              fillColor: '#8b5cf6',
              fillOpacity: 1,
              weight: 3,
            })
              .addTo(mapRef.current)
              .bindPopup('<b>Your Live GPS Location</b>');
          }
          const restLat = order.restaurant_lat ?? 12.9716;
          const restLng = order.restaurant_lng ?? 77.5946;
          drawRoute(restLat, restLng, lat, lng);
        }
      },
      (err) => {
        setGpsActive(false);
        setGpsStatus(`GPS unavailable (${err.message}). Using saved delivery address.`);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  };

  const handleSimulateDriverStep = async () => {
    setSimulating(true);
    try {
      const updated = await apiFetch<Order>(`/api/orders/${order.id}/simulate-driver`, token, {
        method: 'POST',
      });
      onOrderUpdated(updated);
    } finally {
      setSimulating(false);
    }
  };

  const currentStageIdx = STAGES.findIndex((s) => s.key === order.status);
  const historyByStatus = new Map(order.status_history.map((h) => [h.status, h]));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={(e) => {
              e.stopPropagation();
              onBack();
            }}
          >
            <ArrowLeft size={14} /> Back to My Orders
          </button>
          <strong>Track Delivery — {order.id}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={(e) => {
              e.stopPropagation();
              setShowDetailsModal(true);
            }}
          >
            Order Details
          </button>
          <span className={`status-badge ${order.status}`}>
            {order.status === 'PLACED' ? 'PLACED (Waiting for Restaurant Acceptance)' : order.status}
          </span>
        </div>
      </div>

      <div
        className="scroll-body"
        style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 18, alignItems: 'start' }}
      >
        {/* LEFT: Interactive OpenStreetMap + Leaflet + OSRM */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            ref={mapContainerRef}
            style={{
              width: '100%',
              height: 340,
              borderRadius: 12,
              border: '1px solid var(--border)',
              zIndex: 1,
            }}
          />

          <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 6, background: '#fff', padding: 12, borderRadius: 10, border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span>
                <Navigation size={13} color="var(--accent)" style={{ display: 'inline', marginRight: 4 }} />
                <strong>Map:</strong> OpenStreetMap + Leaflet ({routeInfo.source === 'osrm' ? 'OSRM Route' : 'Direct Route'})
              </span>
              <button className={`btn btn-sm ${gpsActive ? 'btn-primary' : ''}`} onClick={toggleLiveCustomerGps}>
                <LocateFixed size={13} /> {gpsActive ? 'Live GPS: ON' : 'Use Live GPS'}
              </button>
            </div>

            {gpsStatus && <div style={{ fontSize: 12, color: gpsActive ? 'var(--purple)' : 'var(--blue)', fontWeight: gpsActive ? 600 : 400 }}>{gpsStatus}</div>}
            {gpsCoords && (
              <div style={{ fontSize: 12, color: 'var(--purple)' }}>
                <strong>Your Live GPS:</strong> ({gpsCoords.lat.toFixed(4)}, {gpsCoords.lng.toFixed(4)})
              </div>
            )}
            {routeInfo.error && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{routeInfo.error}</div>}

            <div>
              <MapPin size={13} color="var(--accent)" style={{ display: 'inline', marginRight: 4 }} />
              <strong>Restaurant:</strong> {order.restaurant_name}{' '}
              {order.restaurant_lat && `(${order.restaurant_lat.toFixed(4)}, ${order.restaurant_lng?.toFixed(4)})`}
            </div>
            <div>
              <MapPin size={13} color="var(--green)" style={{ display: 'inline', marginRight: 4 }} />
              <strong>Destination:</strong> {order.delivery_address}{' '}
              {order.delivery_lat && `(${order.delivery_lat.toFixed(4)}, ${order.delivery_lng?.toFixed(4)})`}
            </div>
            <div>
              <Clock size={13} style={{ display: 'inline', marginRight: 4 }} />
              <strong>Distance:</strong> {routeInfo.distanceKm ?? order.distance_km ?? '—'} km ·{' '}
              <strong>ETA:</strong> ~{order.eta_minutes} mins
            </div>
            <div>
              <strong>Delivery Partner Location:</strong>{' '}
              {order.driver_lat && order.driver_lng ? (
                <span>
                  ({order.driver_lat.toFixed(4)}, {order.driver_lng.toFixed(4)}) —{' '}
                  <span className="badge">
                    {order.driver_location_mode === 'gps' ? 'Real GPS' : 'Simulated Demo Tracking'}
                  </span>
                </span>
              ) : (
                <span style={{ color: 'var(--muted)' }}>No live GPS coordinates yet (not fabricated)</span>
              )}
            </div>
            {['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'].includes(order.status) && (
              <button
                className="btn btn-sm"
                style={{ alignSelf: 'flex-start', marginTop: 4 }}
                disabled={simulating}
                onClick={handleSimulateDriverStep}
              >
                {simulating ? 'Updating...' : 'Demo: Simulate Delivery Partner Step'}
              </button>
            )}
          </div>
        </div>

        {/* RIGHT: Details & 6-Stage Timeline */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)', fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>{order.restaurant_name}</div>
            <div><strong>Deliver to:</strong> {order.delivery_address}</div>
            <div><strong>ETA:</strong> ~{order.eta_minutes} mins</div>
            <div><strong>Payment:</strong> {order.payment_method} ({order.payment_provider}) — <strong>{order.payment_status}</strong></div>
            <div><strong>Total:</strong> ₹{order.total}</div>
            {order.status === 'DELIVERED' && order.delivered_at && (
              <div style={{ color: 'var(--green)', fontWeight: 700, marginTop: 4 }}>
                <CheckCircle2 size={14} style={{ display: 'inline', marginRight: 4 }} />
                Delivered Successfully at {new Date(order.delivered_at).toLocaleTimeString()}
              </div>
            )}
          </div>

          <div style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)' }}>
            <strong style={{ fontSize: 13 }}>Order Status Timeline</strong>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
              {order.status === 'CANCELLED' || order.status === 'REJECTED' ? (
                order.status_history.map((ev, i) => (
                  <div key={i} style={{ fontSize: 12, paddingLeft: 10, borderLeft: '3px solid var(--red)' }}>
                    <strong>{ev.status}</strong> · {new Date(ev.timestamp).toLocaleTimeString()}
                    <div style={{ color: 'var(--muted)' }}>{ev.message}</div>
                  </div>
                ))
              ) : (
                STAGES.map((stage, idx) => {
                  const ev = historyByStatus.get(stage.key);
                  const done = currentStageIdx >= idx;
                  const icon = done ? '✓' : '○';
                  return (
                    <div
                      key={stage.key}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '8px 10px',
                        borderRadius: 10,
                        background: done ? '#f0fdf4' : 'transparent',
                        border: done ? '1px solid #bbf7d0' : '1px solid transparent',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: '50%',
                            display: 'inline-grid',
                            placeItems: 'center',
                            fontWeight: 800,
                            fontSize: 13,
                            background: done ? '#16a34a' : '#e2e8f0',
                            color: done ? '#ffffff' : '#64748b',
                          }}
                        >
                          {icon}
                        </span>
                        <div>
                          <div
                            style={{
                              fontSize: 13,
                              color: done ? '#15803d' : '#64748b',
                              fontWeight: done ? 700 : 500,
                            }}
                          >
                            {stage.label}
                          </div>
                          <div style={{ fontSize: 11.5, color: done ? '#16a34a' : '#94a3b8' }}>
                            {ev ? ev.message : stage.desc}
                          </div>
                        </div>
                      </div>
                      <span style={{ fontSize: 11, color: done ? '#15803d' : '#94a3b8', whiteSpace: 'nowrap' }}>
                        {ev ? new Date(ev.timestamp).toLocaleTimeString() : ''}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {showDetailsModal && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            e.stopPropagation();
            setShowDetailsModal(false);
          }}
        >
          <div className="modal-card" style={{ maxWidth: 500, gap: 14 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0 }}>Order {order.id}</h3>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>{order.restaurant_name}</div>
              </div>
              <span className={`status-badge ${order.status}`}>{order.status}</span>
            </div>

            <div style={{ background: 'var(--bg)', padding: 12, borderRadius: 10, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div><strong>Delivery ETA:</strong> ~{order.eta_minutes} mins</div>
              <div><strong>Delivery Address:</strong> {order.delivery_address}</div>
              <div><strong>Payment:</strong> {order.payment_method} ({order.payment_provider}) — <strong>{order.payment_status}</strong></div>
            </div>

            <div style={{ fontSize: 13 }}>
              <strong>Ordered Items</strong>
              {order.items.map((item) => (
                <div key={item.dish_id} style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                  <span>{item.quantity}x {item.name}</span>
                  <span>₹{item.line_total}</span>
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, marginTop: 8, paddingTop: 6, borderTop: '1px dashed var(--border)' }}>
                <span>Total</span>
                <span>₹{order.total}</span>
              </div>
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <strong style={{ fontSize: 13 }}>Order Progress Timeline</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
                {STAGES.map((stage, idx) => {
                  const ev = historyByStatus.get(stage.key);
                  const done = currentStageIdx > idx || (currentStageIdx === idx && stage.key === 'DELIVERED');
                  const active = currentStageIdx === idx && stage.key !== 'DELIVERED';
                  return (
                    <div
                      key={stage.key}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        paddingLeft: 10,
                        borderLeft: `3px solid ${done ? 'var(--green)' : active ? 'var(--accent)' : 'var(--border)'}`,
                        opacity: done || active ? 1 : 0.55,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 13, fontWeight: done || active ? 700 : 500, color: done ? 'var(--green)' : active ? 'var(--accent-hover)' : 'var(--text)' }}>
                          {done ? '✓' : active ? '●' : '○'} {stage.label}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>{stage.desc}</div>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {ev ? new Date(ev.timestamp).toLocaleTimeString() : 'Pending'}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowDetailsModal(false);
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
