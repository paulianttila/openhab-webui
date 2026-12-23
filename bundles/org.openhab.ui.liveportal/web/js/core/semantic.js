/**
 * openHAB Semantic Model Ontology & Hierarchy Builder
 *
 * Implements pure client-side derivation of openHAB 3/4/5 Semantic Model:
 * Location -> Sub-Location -> Equipment -> Point
 */

export const LOCATIONS = new Set([
  'Apartment', 'Attic', 'Basement', 'Bathroom', 'Bedroom', 'BoilerRoom', 'Building',
  'Carport', 'Cellar', 'Corridor', 'DiningRoom', 'Driveway', 'Entry', 'FamilyRoom',
  'FirstFloor', 'Floor', 'Garage', 'Garden', 'GroundFloor', 'GuestRoom', 'House',
  'Indoor', 'Kitchen', 'LaundryRoom', 'LivingRoom', 'Office', 'Outdoor', 'Patio',
  'Porch', 'Room', 'SecondFloor', 'Shed', 'SummerHouse', 'Terrace', 'ThirdFloor', 'Veranda'
]);

export const EQUIPMENT = new Set([
  'AirConditioner', 'AudioReceiver', 'Battery', 'Blinds', 'Boiler', 'Camera', 'Car',
  'CeilingFan', 'CleaningRobot', 'Dishwasher', 'Door', 'Dryer', 'EVCharger', 'ElectronicInvoicingMachine',
  'Fan', 'Freezer', 'GarageDoor', 'Gate', 'HVAC', 'HeatPump', 'Heater', 'Inverter',
  'IrrigationSystem', 'KitchenHood', 'LawnMower', 'LightStripe', 'Lightbulb', 'Lock',
  'Microwave', 'MotionDetector', 'NetworkAppliance', 'Oven', 'PowerInverter', 'PowerOutlet',
  'Projector', 'Pump', 'RadiatorControl', 'Receiver', 'Refrigerator', 'RemoteControl',
  'Rollershutter', 'Screen', 'SecuritySystem', 'Sensor', 'Siren', 'SmokeDetector',
  'SolarPanel', 'Speaker', 'Television', 'Thermostat', 'Valve', 'VoiceAssistant',
  'WashingMachine', 'WeatherStation', 'Webcam', 'WhiteGoods', 'Window'
]);

export const POINTS = new Set([
  'Alarm', 'Configuration', 'Control', 'Measurement', 'Opening', 'Point', 'Property',
  'SetPoint', 'Setpoint', 'Status', 'Switch'
]);

export const PROPERTIES = new Set([
  'Air', 'ArealDensity', 'Button', 'CarbonDioxide', 'CarbonMonoxide', 'Cold', 'Color',
  'ColorTemperature', 'Current', 'Duration', 'Dust', 'ElectricCurrent', 'Electricity',
  'Energy', 'EnergyPrice', 'Flow', 'Frequency', 'Gas', 'Heat', 'Heating', 'Hot',
  'Humidity', 'Illuminance', 'Level', 'Light', 'LockState', 'LowBattery', 'Moisture',
  'Motion', 'Noise', 'Oil', 'OpenState', 'Opening', 'Ozone', 'Particle', 'Power',
  'Presence', 'Pressure', 'Precipitation', 'Price', 'Rain', 'Radiation', 'RSSI',
  'SignalStrength', 'Smoke', 'SoundVolume', 'Speed', 'State', 'Tamper', 'Tampering',
  'Tariff', 'Temperature', 'Time', 'Timestamp', 'Ultraviolet', 'Vibration', 'Voltage',
  'Volume', 'Water', 'Wind'
]);

/**
 * Classifies an item's semantic role and details based on its tags.
 * @param {Object} item - openHAB item object
 * @returns {Object} Semantic classification
 */
export function classifyItemSemantic(item) {
  const tags = Array.isArray(item.tags) ? item.tags : [];
  let role = null;
  let semanticClass = null;
  let semanticProperty = null;

  for (const tag of tags) {
    if (tag === 'Location' || LOCATIONS.has(tag)) {
      role = 'Location';
      if (LOCATIONS.has(tag) && tag !== 'Location') {
        semanticClass = tag;
      } else if (!semanticClass) {
        semanticClass = tag;
      }
    } else if (tag === 'Equipment' || EQUIPMENT.has(tag)) {
      if (!role || role === 'Point') {
        role = 'Equipment';
      }
      if (EQUIPMENT.has(tag) && tag !== 'Equipment') {
        semanticClass = tag;
      } else if (!semanticClass) {
        semanticClass = tag;
      }
    } else if (POINTS.has(tag)) {
      role = 'Point';
      if (tag !== 'Point') {
        semanticClass = tag;
      } else if (!semanticClass) {
        semanticClass = tag;
      }
    } else if (PROPERTIES.has(tag)) {
      semanticProperty = tag;
    }
  }

  return {
    role,
    semanticClass: semanticClass || role,
    semanticProperty,
    isSemantic: role !== null
  };
}

/**
 * Builds the complete hierarchical semantic tree and cross-cutting property index.
 * @param {Map<string, Object>} itemsMap - Map of itemName -> item
 * @param {Object} [options]
 * @param {string[]} [options.excludePrefixes] - Optional prefixes to filter for health diagnostics
 * @returns {Object} Tree roots, lookup maps, properties index, and health stats
 */
export function buildSemanticModel(itemsMap, options = {}) {
  const excludePrefixes = options.excludePrefixes || [];

  const locationNodes = new Map();
  const equipmentNodes = new Map();
  const propertiesMap = new Map();
  const allTaggedItems = [];
  const orphans = [];
  const unclassifiedItems = [];

  // Pass 1: Semantic classification
  const classifiedMap = new Map();
  for (const [name, item] of itemsMap.entries()) {
    const sem = classifyItemSemantic(item);
    const node = {
      item,
      name: item.name,
      label: item.label || item.name,
      type: item.type,
      state: item.state,
      role: sem.role,
      semanticClass: sem.semanticClass,
      semanticProperty: sem.semanticProperty,
      isSemantic: sem.isSemantic,
      parentName: null,
      subLocations: [],
      equipment: [],
      points: []
    };
    classifiedMap.set(name, node);

    if (sem.isSemantic) {
      allTaggedItems.push(node);
      if (sem.role === 'Location') {
        locationNodes.set(name, node);
      } else if (sem.role === 'Equipment') {
        equipmentNodes.set(name, node);
      }

      if (sem.semanticProperty) {
        if (!propertiesMap.has(sem.semanticProperty)) {
          propertiesMap.set(sem.semanticProperty, []);
        }
        propertiesMap.get(sem.semanticProperty).push(node);
      }
    } else {
      if (item.type !== 'Group') {
        unclassifiedItems.push(node);
      }
    }
  }

  // Pass 2: Single Semantic Parent resolution
  // Point -> parent Equipment or Location
  // Equipment -> parent Location or Equipment
  // Location -> parent Location
  for (const node of allTaggedItems) {
    const parentGroups = Array.isArray(node.item.groupNames) ? node.item.groupNames : [];

    if (node.role === 'Point') {
      // Prefer Equipment parent over Location parent
      let equipParent = null;
      let locParent = null;

      for (const g of parentGroups) {
        const parentNode = classifiedMap.get(g);
        if (!parentNode) continue;
        if (parentNode.role === 'Equipment' && !equipParent) equipParent = parentNode;
        if (parentNode.role === 'Location' && !locParent) locParent = parentNode;
      }

      const parent = equipParent || locParent;
      if (parent) {
        node.parentName = parent.name;
        parent.points.push(node);
      } else {
        orphans.push(node);
      }
    } else if (node.role === 'Equipment') {
      let locParent = null;
      let equipParent = null;

      for (const g of parentGroups) {
        const parentNode = classifiedMap.get(g);
        if (!parentNode) continue;
        if (parentNode.role === 'Location' && !locParent) locParent = parentNode;
        if (parentNode.role === 'Equipment' && !equipParent) equipParent = parentNode;
      }

      const parent = locParent || equipParent;
      if (parent) {
        node.parentName = parent.name;
        if (parent.role === 'Location') {
          parent.equipment.push(node);
        } else if (parent.role === 'Equipment') {
          parent.equipment.push(node);
        }
      } else {
        orphans.push(node);
      }
    } else if (node.role === 'Location') {
      let locParent = null;
      for (const g of parentGroups) {
        const parentNode = classifiedMap.get(g);
        if (parentNode && parentNode.role === 'Location') {
          locParent = parentNode;
          break;
        }
      }
      if (locParent) {
        node.parentName = locParent.name;
        locParent.subLocations.push(node);
      }
    }
  }

  // Pass 3: Find Root Locations
  const rootLocations = [];
  for (const loc of locationNodes.values()) {
    if (!loc.parentName) {
      rootLocations.push(loc);
    }
  }

  // Sort sub-nodes alphabetically by label/name
  function sortNodes(loc) {
    loc.subLocations.sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
    loc.equipment.sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
    loc.points.sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
    for (const sub of loc.subLocations) sortNodes(sub);
    for (const eq of loc.equipment) {
      eq.points.sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
    }
  }
  for (const root of rootLocations) sortNodes(root);
  rootLocations.sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));

  // Pass 4: Health & Diagnostics stats
  const totalItemsCount = itemsMap.size;
  const groupsCount = Array.from(itemsMap.values()).filter(i => i.type === 'Group').length;
  const filteredUntagged = unclassifiedItems.filter(
    u => !excludePrefixes.some(p => u.name.startsWith(p))
  );

  const eligibleItemsCount = totalItemsCount - (unclassifiedItems.length - filteredUntagged.length);
  const coveragePct = eligibleItemsCount > 0
    ? ((allTaggedItems.length / eligibleItemsCount) * 100).toFixed(1)
    : '0.0';
  const totalCoveragePct = totalItemsCount > 0
    ? ((allTaggedItems.length / totalItemsCount) * 100).toFixed(1)
    : '0.0';

  return {
    rootLocations,
    locationNodes,
    equipmentNodes,
    propertiesMap,
    orphans,
    untaggedItems: filteredUntagged,
    allUntaggedCount: unclassifiedItems.length,
    stats: {
      totalItems: totalItemsCount,
      groupsCount,
      locationsCount: locationNodes.size,
      equipmentCount: equipmentNodes.size,
      pointsCount: allTaggedItems.length - locationNodes.size - equipmentNodes.size,
      taggedCount: allTaggedItems.length,
      orphansCount: orphans.length,
      untaggedCount: filteredUntagged.length,
      coveragePct: parseFloat(coveragePct),
      totalCoveragePct: parseFloat(totalCoveragePct)
    }
  };
}

/**
 * Recursively collects all points belonging to a location (including sub-locations and equipment).
 * @param {Object} locNode
 * @returns {Object[]} Array of point nodes
 */
export function getAllPointsUnderLocation(locNode) {
  const points = [...locNode.points];
  for (const eq of locNode.equipment) {
    points.push(...eq.points);
  }
  for (const sub of locNode.subLocations) {
    points.push(...getAllPointsUnderLocation(sub));
  }
  return points;
}

/**
 * Dynamically aggregates telemetry KPIs for a specific location node.
 * Evaluates points matching semantic properties (Temperature, Humidity, Power, Light, OpenState).
 * @param {Object} locNode - Location tree node
 * @returns {Object} Computed KPI summary
 */
export function calculateLocationKpis(locNode) {
  const allPoints = getAllPointsUnderLocation(locNode);

  const temps = [];
  const humidities = [];
  let totalWatts = 0;
  let activeLightsCount = 0;
  let totalLightsCount = 0;
  let openContactsCount = 0;
  let totalContactsCount = 0;

  for (const pt of allPoints) {
    const val = parseFloat(pt.item.state);
    const prop = pt.semanticProperty;
    const itemType = pt.type;
    const stateStr = String(pt.item.state || '').toUpperCase();

    // 1. Temperature KPI
    if (prop === 'Temperature' && !isNaN(val)) {
      temps.push(val);
    }

    // 2. Humidity KPI
    if (prop === 'Humidity' && !isNaN(val) && val >= 0 && val <= 100) {
      humidities.push(val);
    }

    // 3. Power KPI (Watts)
    if (prop === 'Power' && !isNaN(val) && val > 0) {
      totalWatts += val;
    }

    // 4. Lighting KPI (Active vs Total)
    if (prop === 'Light' || (Array.isArray(pt.item.tags) && pt.item.tags.includes('Light')) || (pt.semanticClass === 'Switch' && itemType && itemType.includes('Switch') && pt.name.toLowerCase().includes('val'))) {
      totalLightsCount++;
      if (stateStr === 'ON' || (!isNaN(val) && val > 0)) {
        activeLightsCount++;
      }
    }

    // 5. Open/Closed Contacts
    if (prop === 'OpenState' || (itemType && itemType.includes('Contact'))) {
      totalContactsCount++;
      if (stateStr === 'OPEN') {
        openContactsCount++;
      }
    }
  }

  const avgTemp = temps.length > 0
    ? (temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1)
    : null;

  const avgHumidity = humidities.length > 0
    ? Math.round(humidities.reduce((a, b) => a + b, 0) / humidities.length)
    : null;

  return {
    pointsCount: allPoints.length,
    avgTemp: avgTemp !== null ? `${avgTemp} °C` : null,
    avgHumidity: avgHumidity !== null ? `${avgHumidity} %` : null,
    totalWatts: totalWatts > 0 ? (totalWatts >= 1000 ? `${(totalWatts / 1000).toFixed(2)} kW` : `${Math.round(totalWatts)} W`) : null,
    activeLightsCount,
    totalLightsCount,
    openContactsCount,
    totalContactsCount
  };
}
