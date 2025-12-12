// --- GLOBAL VARIABLES ---
let toiletData = null;
let allLocations = [];
let markerClusterGroup = null;
let heatmapLayer = null; 
let map;
let featuresChart, topRegionsChart, handicapPercentChart, typePieChart;

// Filter States
let currentTypeFilter = 'all';
let currentRegion = 'all';
let filterFree = false;
let filterBaby = false;
let filterWater = false;
let showHeatmap = false; 

let selectedLocationId = null;

// --- 1. HELPERS & TRANSLATION ENGINE ---

const translations = {
    'ja': 'Yes',
    'nej': 'No',
    'ved ikke': 'Unknown',
    'handicap': 'Disabled',
    'pissoir': 'Urinal',
    'unisex': 'Unisex',
    'changing place': 'Changing Place',
    'pusle': 'Baby Change'
};

// Advanced Text Translator
function translateText(text) {
    if (!text) return '';
    let t = text;

    // Translation Rules (Danish -> English)
    const rules = [
        { from: /Åbningstider:?/gi, to: 'Opening hours:' },
        { from: /Placering:?/gi, to: 'Location:' },
        { from: /Døgnåbent/gi, to: 'Open 24/7' },
        { from: /Helårsåbent/gi, to: 'Open all year' },
        { from: /Sæsonåbent/gi, to: 'Seasonal' },
        { from: /Lukket/gi, to: 'Closed' },
        { from: /Åbent/gi, to: 'Open' },
        { from: / fra /gi, to: ' from ' },
        { from: / til /gi, to: ' to ' },
        { from: / uge /gi, to: ' week ' },
        { from: /Påske/gi, to: 'Easter' },
        { from: /Efterårsferie/gi, to: 'Autumn holiday' },
        { from: /Mandag/gi, to: 'Monday' },
        { from: /Tirsdag/gi, to: 'Tuesday' },
        { from: /Onsdag/gi, to: 'Wednesday' },
        { from: /Torsdag/gi, to: 'Thursday' },
        { from: /Fredag/gi, to: 'Friday' },
        { from: /Lørdag/gi, to: 'Saturday' },
        { from: /Søndag/gi, to: 'Sunday' },
        { from: /Hverdage/gi, to: 'Weekdays' },
        { from: /Betaling/gi, to: 'Payment' },
        { from: /Gratis/gi, to: 'Free' },
        { from: /Mønt/gi, to: 'Coin' },
        { from: /Kort/gi, to: 'Card' }
    ];

    rules.forEach(r => {
        t = t.replace(r.from, r.to);
    });

    return t;
}

function normalizeType(rawType) {
    if (!rawType) return 'Unisex';
    const t = String(rawType).toLowerCase();
    
    
    if (t.includes('pissoir') || t.includes('urinal')) return 'Urinal';
    if (t.includes('changing') || t.includes('pusle')) return 'Changing Place';
    if (t.includes('handicap') || t.includes('disabled')) return 'Disabled';
    
    return 'Unisex';
}

function parseBoolean(val) {
    if (!val) return 'Unknown';
    const v = String(val).toLowerCase().trim();
    if (v === 'ja' || v === 'yes' || v === 'true') return true;
    if (v === 'nej' || v === 'no' || v === 'false') return false;
    return 'Unknown';
}

// Extract opening hours AFTER translation
function extractOpeningHours(text) {
    if (!text) return '';
   
    const translated = translateText(text);

    const match = String(translated).match(/Opening hours:?\s*([\s\S]*)/i);
    return match ? match[1].trim() : '';
}

function buildDataStructures(rows) {
  const regionsMap = new Map();
  const typeSummary = { handicap: 0, unisex: 0, pissoir: 0, changing: 0 };
  let freeCount = 0;
  let babyCount = 0;

  allLocations = [];

  rows.forEach((row, index) => {
    const lat = parseFloat(row.Latitude);
    const lon = parseFloat(row.Longitude);
    
    if (Number.isNaN(lat) || Number.isNaN(lon)) return;

    const normType = normalizeType(row.type); 
    
    const isFree = parseBoolean(row.Betaling) === false; 
    const hasBabyChange = parseBoolean(row.Puslebord) === true;
    const hasWater = parseBoolean(row.Vandhane) === true;
    
    let imageUrl = null;
    if (row.Billeder) {
        const rawImg = String(row.Billeder);
        const match = rawImg.match(/(sites\/default\/files\/images\/[^.]+\.(jpg|png|jpeg))/i); 
        if (match) {
            imageUrl = 'https://godadgang.dk/' + match[0]; 
        }
    }

    // Aggregations using English keys
    if (normType === 'Disabled') typeSummary.handicap++;
    else if (normType === 'Unisex') typeSummary.unisex++;
    else if (normType === 'Urinal') typeSummary.pissoir++;
    else if (normType === 'Changing Place') typeSummary.changing++;

    if (isFree) freeCount++;
    if (hasBabyChange) babyCount++;

    if (!regionsMap.has(regionName)) {
      regionsMap.set(regionName, {
        name: regionName,
        handicap: 0, unisex: 0, pissoir: 0, changing: 0, total: 0
      });
    }
    const region = regionsMap.get(regionName);
    if (normType === 'Disabled') region.handicap++;
    else if (normType === 'Unisex') region.unisex++;
    else if (normType === 'Urinal') region.pissoir++;
    else if (normType === 'Changing Place') region.changing++;
    region.total++;

    // Translate Description logic
    const translatedBody = translateText(row.Body || '');

    const locationObj = {
      id: index,
      lat, lon,
      type: normType,
      region: regionName,
      city: row.City,
      address: row.Street || row.Address || 'Unknown Address',
      postal: row.Postalcode || '',
      isFree,
      hasBabyChange,
      hasWater,
      isHandicap: normType === 'Disabled',
      description: translatedBody,
      openingHours: extractOpeningHours(row.Body),
      imageUrl: imageUrl
    };
    
    allLocations.push(locationObj);
  });

  toiletData = {
    total_toilets: allLocations.length,
    regions: Array.from(regionsMap.values()),
    type_summary: typeSummary,
    stats: { free: freeCount, baby: babyCount }
  };
}

// --- 2. FILTERING LOGIC ---

function locationPassesFilters(loc) {
  if (currentRegion !== 'all' && loc.region !== currentRegion) return false;
  
  if (currentTypeFilter === 'handicap' && loc.type !== 'Disabled') return false;
  if (currentTypeFilter === 'unisex' && loc.type !== 'Unisex') return false;
  if (currentTypeFilter === 'other' && (loc.type === 'Disabled' || loc.type === 'Unisex')) return false;
  
  if (filterFree && !loc.isFree) return false;
  if (filterBaby && !loc.hasBabyChange) return false;
  if (filterWater && !loc.hasWater) return false;
  return true;
}

function applyFiltersAndRefresh() {
    const filtered = allLocations.filter(locationPassesFilters);
    
    // Update Stats
    if(document.getElementById('totalCount')) {
        document.getElementById('totalCount').textContent = filtered.length;
        document.getElementById('handicapCount').textContent = filtered.filter(l => l.type === 'Disabled').length;
        document.getElementById('freeCount').textContent = filtered.filter(l => l.isFree).length;
        document.getElementById('babyCount').textContent = filtered.filter(l => l.hasBabyChange).length;
    }

    // Update Map Elements
    updateMapMarkers(filtered);
    updateHeatmap(filtered); 
    
    // Update Charts
    updateCharts(filtered);

    // Zoom Logic
    if (map && markerClusterGroup && filtered.length > 0) {
        const bounds = markerClusterGroup.getBounds();
        if (bounds.isValid()) {
            map.fitBounds(bounds, { padding: [50, 50], maxZoom: 15 });
        }
    } else if (map) {
        map.setView([56.2, 10.5], 7);
    }
}

// --- 3. MAP FUNCTIONS ---

function initMap() {
  map = L.map('map').setView([56.2, 10.5], 7);
  
  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19
  }).addTo(map);

  markerClusterGroup = L.markerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 50,
      spiderfyOnMaxZoom: true
  });
  map.addLayer(markerClusterGroup);

  heatmapLayer = L.heatLayer([], { radius: 25, blur: 15, maxZoom: 12 });

  document.getElementById('locateBtn').addEventListener('click', () => {
      if(!navigator.geolocation) {
          alert("Geolocation is not supported");
          return;
      }
      navigator.geolocation.getCurrentPosition(position => {
          const {latitude, longitude} = position.coords;
          map.setView([latitude, longitude], 14);
          L.marker([latitude, longitude], {
              icon: L.divIcon({
                  className: 'user-loc-icon',
                  html: '<div style="background:#2563EB;width:14px;height:14px;border-radius:50%;border:2px solid white;box-shadow:0 0 8px rgba(0,0,0,0.5);"></div>'
              })
          }).addTo(map).bindPopup("You are here").openPopup();
      });
  });
}

function updateHeatmap(locations) {
    if (!heatmapLayer) return;
    const heatPoints = locations.map(l => [l.lat, l.lon, 1]);
    heatmapLayer.setLatLngs(heatPoints);
}

function getMarkerIcon(location) {
  let color = '#9333EA';
  let icon = 'fa-person';
  if (location.type === 'Disabled') { color = '#E68161'; icon = 'fa-wheelchair'; }
  else if (location.type === 'Urinal') { color = '#22C55E'; icon = 'fa-mars'; }
  else if (location.type === 'Changing Place') { color = '#3B82F6'; icon = 'fa-baby'; }

  const html = `<div style="background-color: ${color}; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 2px solid white; box-shadow: 0 2px 5px rgba(0,0,0,0.3);">
                    <i class="fa-solid ${icon}" style="color: white; font-size: 14px;"></i>
                </div>`;

  return L.divIcon({ className: 'custom-pin', html: html, iconSize: [32, 32], iconAnchor: [16, 32], popupAnchor: [0, -34] });
}

function buildPopupHtml(loc) {
    
    const googleMapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lon}`;
    
    const badge = (condition, text, icon) => `<span class="amenity-badge ${condition ? 'yes' : 'no'}"><i class="fa-solid ${icon}"></i> ${text}</span>`;
    let imgHtml = loc.imageUrl ? `<img src="${loc.imageUrl}" class="popup-image" onerror="this.style.display='none'"/>` : '';

    let formattedHours = '';
    if (loc.openingHours) {
       
        formattedHours = `<div class="popup-hours" style="font-size:0.85rem; background:#f9f9f9; padding:8px; border-radius:4px; margin-bottom:8px; border-left:3px solid #3b82f6;"><strong>🕒 Opening Hours:</strong><br>${loc.openingHours.replace(/\n/g, '<br>')}</div>`;
    }

    return `
        <div class="toilet-popup">
            <div class="popup-header">
                <div class="popup-type">${loc.type}</div>
                <div class="popup-address">${loc.address}, ${loc.city || ''}</div>
            </div>
            ${imgHtml}
            <div class="popup-amenities">
                ${badge(loc.isFree, 'Free', 'fa-money-bill-1-wave')}
                ${badge(loc.hasBabyChange, 'Baby', 'fa-baby')}
                ${badge(loc.hasWater, 'Water', 'fa-faucet-drip')}
            </div>
            ${formattedHours}
            <div class="popup-actions">
                <a href="${googleMapsUrl}" target="_blank" class="btn-directions" style="display:block; text-align:center; padding:10px; background:#3b82f6; color:white; text-decoration:none; border-radius:6px; font-weight:bold; margin-bottom:5px;">
                    <i class="fa-solid fa-diamond-turn-right"></i> Get Directions
                </a>
                <button class="btn btn--outline btn--sm" style="width:100%; margin-top:5px;" onclick="window.findNearby(${loc.id})">
                    <i class="fa-solid fa-list-ul"></i> Show Nearby Alternatives
                </button>
            </div>
        </div>`;
}

function updateMapMarkers(locations) {
    if (!markerClusterGroup) return;
    markerClusterGroup.clearLayers();
    
    const markers = locations.map(loc => {
        const marker = L.marker([loc.lat, loc.lon], { icon: getMarkerIcon(loc) });
        marker.bindPopup(buildPopupHtml(loc));
        marker.locationId = loc.id; 
        marker.on('click', () => { selectedLocationId = loc.id; });
        return marker;
    });
    markerClusterGroup.addLayers(markers);
}

// --- NEARBY LOGIC ---
window.findNearby = function(id) {
    const selected = allLocations.find(l => l.id === id);
    if(selected) handleNearbyLogic(selected);
};

function handleNearbyLogic(selected) {
    const panel = document.getElementById('nearbyPanel');
    const list = document.getElementById('nearbyList');
    const info = document.getElementById('nearbyInfo');
    
    panel.classList.remove('is-hidden');
    info.innerHTML = `Closest to <strong>${selected.address}</strong>:`;
    list.innerHTML = '';

    const candidates = allLocations.filter(locationPassesFilters).filter(l => l.id !== selected.id);
    const withDist = candidates.map(l => {
        const dist = map.distance([selected.lat, selected.lon], [l.lat, l.lon]);
        return { ...l, distance: dist };
    });

    withDist.sort((a, b) => a.distance - b.distance);
    const nearest = withDist.slice(0, 5);

    if (nearest.length === 0) { list.innerHTML = '<li>No nearby toilets match current filters.</li>'; return; }

    nearest.forEach(loc => {
        const li = document.createElement('li');
        li.className = 'nearby-item';
        li.innerHTML = `<div><div class="nearby-type">${loc.type}</div><div class="nearby-location">${loc.address}</div></div><div class="nearby-distance">${(loc.distance / 1000).toFixed(2)} km</div>`;
        li.onclick = () => { map.flyTo([loc.lat, loc.lon], 16); };
        list.appendChild(li);
    });
}

document.getElementById('closeNearbyBtn').addEventListener('click', () => {
    document.getElementById('nearbyPanel').classList.add('is-hidden');
});

// --- 4. CHARTS ---

function initCharts() {
    const ctxPie = document.getElementById('typePieChart').getContext('2d');
    typePieChart = new Chart(ctxPie, {
        type: 'doughnut',
        data: { labels: ['Disabled', 'Unisex', 'Other'], datasets: [{ data: [0, 0, 0], backgroundColor: ['#fc8d62', '#66c2a5', '#8da0cb'] }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' }, datalabels: { color: '#fff', formatter: (value, ctx) => { let sum = 0; ctx.chart.data.datasets[0].data.map(d => sum+=d); return value>0?(value*100/sum).toFixed(1)+'%':''; } } } },
        plugins: [ChartDataLabels]
    });

    const ctxFeat = document.getElementById('featuresChart').getContext('2d');
    featuresChart = new Chart(ctxFeat, {
        type: 'bar',
        data: { labels: ['Free Access', 'Baby Changing', 'Water'], datasets: [{ label: 'Facilities', data: [0, 0, 0], backgroundColor: ['#1b9e77', '#7570b3', '#d95f02'] }] },
        options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
    });

    const ctxReg = document.getElementById('topRegionsChart').getContext('2d');
    topRegionsChart = new Chart(ctxReg, {
        type: 'bar',
        data: { labels: [], datasets: [{ label: 'Total Toilets', data: [], backgroundColor: '#1f78b4' }] },
        options: { responsive: true, maintainAspectRatio: false }
    });

    const ctxAcc = document.getElementById('handicapPercentChart').getContext('2d');
    handicapPercentChart = new Chart(ctxAcc, {
        type: 'bar',
        data: { labels: [], datasets: [{ label: '% Accessible', data: [], backgroundColor: '#E68161' }] },
        options: { responsive: true, maintainAspectRatio: false, scales: { y: { max: 100 } } }
    });
}

function updateCharts(filteredData) {
    if (!typePieChart) return;
    const handicap = filteredData.filter(l => l.type === 'Disabled').length;
    const unisex = filteredData.filter(l => l.type === 'Unisex').length;
    const other = filteredData.length - handicap - unisex;
    typePieChart.data.datasets[0].data = [handicap, unisex, other];
    typePieChart.update();

    const free = filteredData.filter(l => l.isFree).length;
    const baby = filteredData.filter(l => l.hasBabyChange).length;
    const water = filteredData.filter(l => l.hasWater).length;
    featuresChart.data.datasets[0].data = [free, baby, water];
    featuresChart.update();

    const regionMap = new Map();
    filteredData.forEach(l => {
        if (!regionMap.has(l.region)) regionMap.set(l.region, { total: 0, handicap: 0 });
        const r = regionMap.get(l.region);
        r.total++;
        if (l.type === 'Disabled') r.handicap++;
    });
    const regionArray = Array.from(regionMap.entries()).map(([name, stats]) => ({ name, total: stats.total, pct: (stats.handicap / stats.total) * 100 }));

    // HIDE Top Regions Chart if specific region selected
    const topRegionsCanvas = document.getElementById('topRegionsChart');
    const topRegionsContainer = topRegionsCanvas.closest('.chart-container') || topRegionsCanvas.parentElement;
    
    if (topRegionsContainer) {
        if (currentRegion !== 'all') {
            topRegionsContainer.style.display = 'none';
        } else {
            topRegionsContainer.style.display = 'block';
            const topRegions = [...regionArray].sort((a,b) => b.total - a.total).slice(0, 10);
            topRegionsChart.data.labels = topRegions.map(r => r.name);
            topRegionsChart.data.datasets[0].data = topRegions.map(r => r.total);
            topRegionsChart.update();
        }
    }

    const topAcc = [...regionArray].filter(r => r.total > 5).sort((a,b) => b.pct - a.pct).slice(0, 10);
    handicapPercentChart.data.labels = topAcc.map(r => r.name);
    handicapPercentChart.data.datasets[0].data = topAcc.map(r => r.pct.toFixed(1));
    handicapPercentChart.update();
}

// --- 5. INITIALIZATION ---

function setupControls() {
    document.querySelectorAll('.filter-buttons .btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            document.querySelectorAll('.filter-buttons .btn').forEach(b => { b.classList.remove('active', 'btn--primary'); b.classList.add('btn--secondary'); });
            e.currentTarget.classList.remove('btn--secondary');
            e.currentTarget.classList.add('active', 'btn--primary');
            currentTypeFilter = e.currentTarget.dataset.filter;
            applyFiltersAndRefresh();
        });
    });

    document.getElementById('toggleHeatmap').addEventListener('change', (e) => {
        showHeatmap = e.target.checked;
        if(showHeatmap) {
            map.addLayer(heatmapLayer);
            map.removeLayer(markerClusterGroup); 
        } else {
            map.removeLayer(heatmapLayer);
            map.addLayer(markerClusterGroup);
        }
    });

    document.getElementById('filterFree').addEventListener('change', (e) => { filterFree = e.target.checked; applyFiltersAndRefresh(); });
    document.getElementById('filterBaby').addEventListener('change', (e) => { filterBaby = e.target.checked; applyFiltersAndRefresh(); });
    document.getElementById('filterWater').addEventListener('change', (e) => { filterWater = e.target.checked; applyFiltersAndRefresh(); });
    document.getElementById('regionSelect').addEventListener('change', (e) => { currentRegion = e.target.value; applyFiltersAndRefresh(); });
}

function populateRegionDropdown() {
    const select = document.getElementById('regionSelect');
    const regions = [...new Set(allLocations.map(l => l.region))].sort((a,b) => a.localeCompare(b));
    regions.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r; opt.textContent = r; select.appendChild(opt);
    });
}

document.addEventListener('DOMContentLoaded', () => {
    initMap();
    initCharts();
    setupControls();
    
    // Load CSV
    Papa.parse('Merged_Dataset.csv', {
        download: true,
        header: true,
        skipEmptyLines: true,
        complete: function (results) {
            buildDataStructures(results.data);
            populateRegionDropdown();
            applyFiltersAndRefresh();
        },
        error: function(err) {
            console.error("CSV Load Error:", err);
            alert("Could not load CSV. Ensure you are using a local server.");
        }
    });
});