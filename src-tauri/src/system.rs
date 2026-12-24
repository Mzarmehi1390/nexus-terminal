//! Host, CPU, memory and uptime for the sidebar status panel.

use serde::Serialize;
use std::sync::Mutex;
use sysinfo::System;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub host: String,
    pub platform: String,
    pub uptime: u64,
    pub cpu: u32,
    pub mem_total: u64,
    pub mem_used: u64,
    pub sessions: usize,
}

pub struct Monitor {
    sys: Mutex<Option<System>>,
}

impl Monitor {
    pub fn new() -> Self {
        let sys = System::new().ok().map(|mut s| {
            s.refresh_cpu_usage();
            s.refresh_memory();
            s
        });
        Self {
            sys: Mutex::new(sys),
        }
    }

    pub fn snapshot(&self, sessions: usize) -> Snapshot {
        let (cpu, mem_total, mem_used) = {
            let mut guard = self.sys.lock().unwrap();
            match guard.as_mut() {
                Some(sys) => {
                    sys.refresh_cpu_usage();
                    sys.refresh_memory();
                    let cpu = sys.global_cpu_usage().clamp(0.0, 100.0).round() as u32;
                    (cpu, sys.total_memory(), sys.used_memory())
                }
                None => (0, 0, 0),
            }
        };

        let host = System::host_name().unwrap_or_default();
        let name = System::name().unwrap_or_default();
        let version = System::os_version().unwrap_or_default();
        let platform = format!("{} {} · {}", name, version, std::env::consts::ARCH);
        let uptime = System::uptime().unwrap_or(0);

        Snapshot {
            host,
            platform,
            uptime,
            cpu,
            mem_total,
            mem_used,
            sessions,
        }
    }
}
