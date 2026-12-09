export interface AeroSurfaceSpec {
  /** Wing / tail half-panel or surface area (m^2) */
  area: number;
  /** Aspect ratio for induced drag calculation */
  aspectRatio: number;
  /** Oswald efficiency factor (0.7 - 0.85) */
  oswald: number;
  /** Zero-AoA lift coefficient */
  cl0: number;
  /** Lift slope per radian (typical ~5.0 - 5.7) */
  clAlpha: number;
  /** Maximum Cl before stall */
  clMax: number;
  /** Stall angle of attack (degrees) */
  stallDeg: number;
  /** Zero-lift parasite drag coefficient */
  cd0: number;
  /** Center of pressure in body coords: x=Right, y=Up, z=Back (meters from CG) */
  pos: [number, number, number];
  /** Surface normal in body coords (e.g. [0,1,0] for wing/htail, [1,0,0] for vtail) */
  normal: [number, number, number];
  /** Built-in incidence angle (degrees, positive nose-up) */
  incidenceDeg: number;
  /** Control effectiveness: dCl per unit control input */
  controlCl?: number;
}

export interface GearWheelSpec {
  name: 'nose' | 'left' | 'right';
  /** Attachment/rest wheel contact point in body coords: x=Right, y=Up, z=Back (meters from CG) */
  pos: [number, number, number];
  /** Maximum strut travel (m) */
  travelM: number;
  /** Spring stiffness (N/m) */
  springK: number;
  /** Damper coefficient (N*s/m) */
  damperC: number;
  /** Rolling friction coefficient */
  rollFriction: number;
  /** Lateral grip stiffness */
  latFriction: number;
  /** Steerable nosewheel max angle (deg) */
  maxSteerDeg?: number;
}

export type SpeedBrakeMode = 'retracted' | 'armed' | 'extended';

export interface AircraftSpec {
  id: string;
  name: string;
  description: string;
  massKg: number;
  /** Principal moments of inertia [Ixx(pitch), Iyy(yaw), Izz(roll)] in body frame (kg*m^2) */
  inertia: [number, number, number];
  /** Eye camera offset in body coords: x=Right, y=Up, z=Back (meters from CG) */
  eyeOffset: [number, number, number];
  /** Wing span (m) for ground effect calculation */
  wingspanM: number;
  /** Mean aerodynamic chord (m) */
  chordM: number;
  /** Parasite fuselage drag area Cd*A along [X(side), Y(vertical), Z(forward)] (m^2) */
  fuselageDragArea: [number, number, number];
  /** Flap detents in degrees, e.g. [0, 10, 20, 30, 40] */
  flapDetentsDeg: number[];
  /** Extra wing Cl at full flaps */
  flapClMax: number;
  /** Extra wing Cd at full flaps */
  flapCdMax: number;
  /** Pitching moment shift at full flaps (negative = nose down, positive = nose up) */
  flapPitchMoment: number;
  /** Whether landing gear can be retracted with G */
  retractableGear: boolean;
  /** Extra drag area when gear is extended (m^2) */
  gearDragArea: number;
  /** Whether left/right toe brakes operate independently */
  differentialBrakes: boolean;
  /** Max brake deceleration force per main wheel (N) */
  maxBrakeForceN: number;
  engine: {
    /** Propulsion type: 'piston' (fixed-pitch prop) or 'jet' (high-bypass turbofan) */
    type?: 'piston' | 'jet';
    /** Rated shaft power at sea level (Watts, used for piston) */
    maxPowerW: number;
    /** Idle RPM (or idle N1 % for jets, e.g. 22) */
    idleRpm: number;
    /** Maximum static/cruise RPM (or max N1 % for jets, e.g. 100) */
    maxRpm: number;
    /** Propeller efficiency at cruise (0.72 - 0.84) */
    propEfficiency: number;
    /** Static thrust ceiling at 0 airspeed (N) */
    maxStaticThrustN: number;
    /** Subtle P-factor / torque roll coefficient (0 for twin jets) */
    torqueFactor: number;
  };
  surfaces: {
    leftWing: AeroSurfaceSpec;
    rightWing: AeroSurfaceSpec;
    hTail: AeroSurfaceSpec;
    vTail: AeroSurfaceSpec;
  };
  gear: GearWheelSpec[];
  /** Airspeed indicator reference speeds (knots IAS) */
  speedsKt: {
    vs0: number;
    vs1: number;
    vfe: number;
    vno: number;
    vne: number;
    cruise: number;
    approach: number;
    maxDial: number;
  };
  /** Certified service ceiling in feet MSL (used for AP max altitude & IFR cruise FL) */
  serviceCeilingFt: number;
  /** Optional onboard autopilot capabilities (undefined = manual flight only) */
  autopilot?: {
    hasIlsApproach: boolean;
    hasAutothrottle: boolean;
    maxBankDeg: number;
    maxClimbFpm: number;
    maxDescentFpm: number;
  };
  /** Optional aerodynamic speedbrakes / ground spoilers (undefined = none) */
  speedBrakes?: {
    /** Supports 3-position RET / ARM / EXT with auto ground-spoiler deployment on touchdown */
    hasArmedMode: boolean;
    /** Extra wing Cd at full deployment */
    dragCd: number;
    /** Wing lift reduction (negative Cl delta) at full deployment */
    liftDumpCl: number;
    /** Max deployment fraction in flight (e.g. 0.55 on airliners, 1.0 on GA airbrakes); 1.0 on ground */
    flightDeployFraction: number;
    /** Subtle pitching moment shift at full deployment */
    pitchMoment: number;
  };
}
