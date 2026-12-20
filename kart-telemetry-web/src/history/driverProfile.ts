export type DriverProfile = {
  id: string;
  name: string;
  number: string;
  kartClass: string;
  weightKg: string;
  homeTrack: string;
  note: string;
  updatedAt: string;
};

export type DriverLibrary = {
  activeId: string;
  drivers: DriverProfile[];
};

const DRIVER_LIB_KEY = 'apexkart.drivers.v1';

export function createDefaultDriver(): DriverProfile {
  return {
    id: 'driver-default',
    name: '默认车手',
    number: '',
    kartClass: '270cc 四冲程',
    weightKg: '',
    homeTrack: '',
    note: '',
    updatedAt: new Date().toISOString(),
  };
}

export function loadDriverLibrary(): DriverLibrary {
  try {
    const raw = localStorage.getItem(DRIVER_LIB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DriverLibrary>;
      if (Array.isArray(parsed.drivers) && parsed.drivers.length > 0) {
        const drivers = parsed.drivers.filter(
          (d): d is DriverProfile => !!d && typeof d.id === 'string' && typeof d.name === 'string',
        );
        if (drivers.length > 0) {
          const activeId = drivers.some((d) => d.id === parsed.activeId)
            ? (parsed.activeId as string)
            : drivers[0].id;
          return { activeId, drivers };
        }
      }
    }
  } catch {
    /* ignore */
  }
  const fallback = createDefaultDriver();
  return { activeId: fallback.id, drivers: [fallback] };
}

export function saveDriverLibrary(lib: DriverLibrary): void {
  try {
    localStorage.setItem(DRIVER_LIB_KEY, JSON.stringify(lib));
  } catch {
    /* ignore */
  }
}

export function upsertDriverProfile(
  lib: DriverLibrary,
  profile: Omit<DriverProfile, 'updatedAt'>,
): DriverLibrary {
  const nextItem: DriverProfile = {
    ...profile,
    name: profile.name.trim() || '未命名车手',
    number: profile.number.trim(),
    kartClass: profile.kartClass.trim(),
    weightKg: profile.weightKg.trim(),
    homeTrack: profile.homeTrack.trim(),
    note: profile.note.trim(),
    updatedAt: new Date().toISOString(),
  };
  const exists = lib.drivers.some((d) => d.id === nextItem.id);
  const drivers = exists
    ? lib.drivers.map((d) => (d.id === nextItem.id ? nextItem : d))
    : [...lib.drivers, nextItem];
  const next: DriverLibrary = { activeId: nextItem.id, drivers };
  saveDriverLibrary(next);
  return next;
}

export function deleteDriverProfile(lib: DriverLibrary, id: string): DriverLibrary {
  if (lib.drivers.length <= 1) return lib;
  const drivers = lib.drivers.filter((d) => d.id !== id);
  const activeId = lib.activeId === id ? drivers[0].id : lib.activeId;
  const next: DriverLibrary = { activeId, drivers };
  saveDriverLibrary(next);
  return next;
}
