// Condensed simulator checklists, written for this app from common normal-procedure
// flows. They are NOT copies of manufacturer checklists and have not been verified
// against any FCOM or QRH. Each item is "Challenge | Response".
const phases = spec => Object.entries(spec).map(([name, items]) => ({ name, items: items.map(i => i.split("|")) }));

const airbus = extra => phases({
  "Cockpit preparation": ["Gear pins and covers|Removed", "Fuel quantity|Checked against OFP", "Seat belt signs|On", "ADIRS|NAV", "Baro reference|Set and cross-checked", "MCDU|Route, weights and performance entered"],
  "Before start": ["Parking brake|Set", "Takeoff speeds and thrust|Set", "Windows|Closed", "Beacon|On", ...(extra.start || [])],
  "After start": ["Anti-ice|As required", "ECAM status|Checked", "Pitch trim|Set for takeoff", "Rudder trim|Zero"],
  "Taxi": ["Flight controls|Checked", "Flaps|Set for takeoff", "Weather radar and PWS|On", "Engine mode selector|As required", "Autobrake|MAX", "ECAM takeoff memo|No blue items"],
  "Before takeoff": ["Takeoff runway|Confirmed", "TCAS|TA/RA", "Cabin crew|Advised", "Packs|As required", "Landing and strobe lights|On"],
  "After takeoff / climb": ["Landing gear|Up", "Flaps|Zero", "Packs|On", "Baro reference|STD at transition altitude"],
  "Approach": ["Arrival and approach|Briefed", "Baro reference|Set", "Seat belt signs|On", "Minimums|Set", "Autobrake|As required", ...(extra.approach || [])],
  "Landing": ["Landing gear|Down", "Ground spoilers|Armed", "Flaps|Set for landing", "ECAM landing memo|No blue items"],
  "After landing": ["Flaps|Retracted", "Ground spoilers|Disarmed", "APU|Start as required", "Weather radar and PWS|Off"],
  "Parking": ["Parking brake / chocks|Set", "Engines|Off", "Seat belt signs|Off", "Beacon|Off", "Fuel pumps|Off"],
  "Securing": ["Oxygen crew supply|Off", "Emergency exit lights|Off", "APU bleed and APU|Off", "Batteries|Off"]
});

const boeing = o => phases({
  "Preflight": [...o.preflight, "Flight instruments|Heading and altimeter checked", "Parking brake|Set", "Fuel control switches|Cutoff"],
  "Before start": ["Flight deck door|Closed and locked", "Passenger signs|Set", "MCP|Speed, heading and altitude set", "Takeoff speeds|Set", "CDU preflight|Complete", "Trim|Set for takeoff", "Taxi and takeoff briefing|Complete", "Beacon|On"],
  "Before taxi": [...o.beforeTaxi, "Flight controls|Checked", "Ground equipment|Clear"],
  "Before takeoff": ["Flaps|Set for takeoff", "Takeoff configuration|No warnings", "Cabin|Ready", "Transponder|TA/RA", "Landing and strobe lights|On"],
  "After takeoff": ["Landing gear|Up", "Flaps|Up", ...o.afterTakeoff],
  "Descent": ["Pressurisation|Landing altitude checked", "Landing data|VREF and minimums set", "Autobrake|Set", "Approach briefing|Complete"],
  "Approach": ["Altimeters|Set and cross-checked", "Seat belt signs|On"],
  "Landing": ["Speedbrake|Armed", "Landing gear|Down", "Flaps|Set for landing"],
  "After landing": ["Speedbrake|Down", "Flaps|Up", "Weather radar|Off", "APU|Start as required", "Transponder|Standby"],
  "Shutdown": ["Parking brake / chocks|Set", "Fuel control switches|Cutoff", ...o.shutdown, "Weather radar|Off"],
  "Secure": ["IRS|Off", "Emergency exit lights|Off", "Packs|Off", "APU and battery|Off"]
});

const regional = o => phases({
  "Cockpit preparation": ["Documents and OFP|Checked", "Battery and power|On", ...o.prep, "Flight management|Programmed", "Altimeters|Set"],
  "Before start": ["Parking brake|Set", "Doors|Closed", "Seat belt signs|On", "Beacon|On", ...o.start],
  "Taxi": ["Flight controls|Checked", "Flaps|Set for takeoff", "Trim|Set", "Takeoff speeds|Set", ...o.taxi],
  "Before takeoff": ["Takeoff configuration|Checked", "Transponder|TA/RA", "Cabin|Ready", "Lights|Landing and strobes on"],
  "Climb": ["Landing gear|Up", "Flaps|Up", "Climb power|Set", "Altimeters|STD at transition altitude"],
  "Descent and approach": ["Arrival and approach|Briefed", "Altimeters|Set", "Minimums|Set", "Seat belt signs|On"],
  "Landing": ["Landing gear|Down, three green", "Flaps|Set for landing", ...o.landing],
  "After landing": ["Flaps|Up", "Strobes and landing lights|Off", "Weather radar|Off", "Transponder|Standby"],
  "Shutdown": ["Parking brake|Set", ...o.shutdown, "Beacon|Off", "Battery|Off"]
});

const boeingTwin = o => boeing({
  preflight: ["Oxygen|Tested", "Navigation displays and EFIS|Set", ...(o.preflight || [])],
  beforeTaxi: ["Anti-ice|As required", "Recall / EICAS|Checked", "Autobrake|RTO"],
  afterTakeoff: ["Altimeters|STD at transition altitude"],
  shutdown: ["Hydraulic panel|Set", "Fuel pumps|Off", "Flaps|Up"]
});

export const profiles = {
  a320: { label: "Airbus A318 to A321", types: /^(A318|A319|A320|A321|A19N|A20N|A21N)$/, phases: airbus({ approach: ["Engine mode selector|As required"] }) },
  a330: { label: "Airbus A330 / A340", types: /^(A33\d|A34\d)$/, phases: airbus({ start: ["Trim tank and fuel panel|Checked"] }) },
  a350: { label: "Airbus A350", types: /^(A359|A35K)$/, phases: airbus({}) },
  a380: { label: "Airbus A380", types: /^A388$/, phases: airbus({ start: ["Body wheel steering|Checked"] }) },
  b737: { label: "Boeing 737", types: /^(B73\d|B3[789XM]M)$/, phases: boeing({
    preflight: ["Oxygen|Tested, 100%", "Navigation transfer and display switches|Normal, auto", "Window heat|On", "Pressurisation mode|Auto"],
    beforeTaxi: ["Generators|On", "Probe heat|On", "Anti-ice|As required", "Isolation valve|Auto", "Engine start switches|Continuous", "Autobrake|RTO"],
    afterTakeoff: ["Engine bleeds and packs|On", "Altimeters|STD at transition altitude"],
    shutdown: ["Probe heat|Off", "Hydraulic panel|Set", "Fuel pumps|Off", "Flaps|Up"] }) },
  b747: { label: "Boeing 747", types: /^(B74\w)$/, phases: boeingTwin({ preflight: ["Body gear steering|Armed"] }) },
  b757: { label: "Boeing 757 / 767", types: /^(B75\d|B76\w)$/, phases: boeingTwin({}) },
  b777: { label: "Boeing 777", types: /^(B77\w)$/, phases: boeingTwin({}) },
  b787: { label: "Boeing 787", types: /^(B78\w)$/, phases: boeingTwin({ preflight: ["HUDs|Set"] }) },
  ejet: { label: "Embraer E-Jets", types: /^(E170|E75[LS]|E175|E190|E195|E290|E295)$/, phases: regional({
    prep: ["IRS|Aligned"], start: ["Fuel panel|Set", "APU|Running"], taxi: ["EICAS|Checked", "Autobrake|RTO"], landing: ["Spoilers|Checked"], shutdown: ["Engines|Off", "Fuel pumps|Off"] }) },
  crj: { label: "Bombardier CRJ", types: /^(CRJ\w)$/, phases: regional({
    prep: ["IRS|Aligned"], start: ["Thrust levers|Shutoff", "APU|Running"], taxi: ["EICAS|Checked", "Thrust reversers|Armed"], landing: ["Thrust reversers|Armed"], shutdown: ["Thrust levers|Shutoff", "Fuel pumps|Off"] }) },
  turboprop: { label: "ATR / Dash 8", types: /^(AT4\d|AT7\d|DH8\w)$/, phases: regional({
    prep: ["Propeller and engine controls|Checked"], start: ["Condition levers|Off or fuel shut off", "Fuel pumps|On"], taxi: ["Propeller and condition levers|Set", "Autofeather / power management|Armed or set"], landing: ["Propeller and condition levers|Set for go-around"], shutdown: ["Condition levers|Off or fuel shut off", "Fuel pumps|Off"] }) },
  ga: { label: "Light piston aircraft", types: /^(C1\d\d|C20\d|C21\d|P28\w|PA\d\d|DA4\w|DV20|SR2\w|BE3\d|BE58)$/, phases: phases({
    "Preflight": ["Documents and weight and balance|Checked", "Exterior inspection|Complete", "Fuel quantity and drains|Checked", "Oil|Checked"],
    "Before start": ["Seats and belts|Secured", "Brakes|Set", "Avionics|Off", "Fuel selector|Both or fullest tank", "Circuit breakers|In"],
    "Engine start": ["Mixture|As required", "Propeller area|Clear", "Ignition|Start", "Oil pressure|Rising"],
    "Run-up": ["Flight controls|Free and correct", "Magnetos|Checked", "Carburettor heat|Checked if fitted", "Instruments|Set", "Trim|Takeoff"],
    "Before takeoff": ["Flaps|Set", "Mixture|Set", "Transponder|ALT"],
    "Cruise": ["Power|Set", "Mixture|Leaned", "Fuel tank|Monitored"],
    "Before landing": ["Fuel selector|Both or fullest tank", "Mixture|Rich", "Propeller|Forward if fitted", "Landing gear|Down if retractable", "Flaps|As required"],
    "Shutdown": ["Avionics|Off", "Mixture|Idle cut-off", "Magnetos|Off", "Master switch|Off"] }) },
  generic: { label: "Other aircraft", types: /^$/, phases: phases({
    "Preflight": ["Flight plan|Reviewed", "Weather|Checked", "Fuel and payload|Loaded in the simulator", "Aircraft documentation checklist|Reviewed"],
    "Before takeoff": ["Flaps and trim|Set", "Flight controls|Checked", "Transponder|On"],
    "Approach and landing": ["Arrival|Briefed", "Altimeters|Set", "Gear and flaps|Set"],
    "Shutdown": ["Parking brake|Set", "Engines|Off", "Electrics|Off"] }) }
};

export function profileFor(type) {
  const code = String(type || "").trim().toUpperCase().split("/")[0];
  return Object.keys(profiles).find(key => profiles[key].types.test(code)) || "generic";
}
