//! Host, CPU, memory and uptime for the sidebar status panel, plus per-process
//! CPU and memory aggregation for the project resource manager.

use crate::runner::Runner;
use crate::sessions::SessionManager;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use sysinfo::{ProcessesToUpdate, System};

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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessUsage {
    pub id: String,
    pub kind: String,
    pub pid: u32,
    pub cpu: f32,
    pub memory: u64,
    pub processes: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSnapshot {
    pub cpu: u32,
    pub mem_total: u64,
    pub mem_used: u64,
    pub usage: Vec<ProcessUsage>,
}

/// Aggregates CPU and memory over the process tree under each managed root.
/// Pure so it can be tested without live processes.
fn aggregate_usage(
    processes: &HashMap<u32, (Option<u32>, f32, u64)>,
    roots: &[(String, String, u32)],
) -> Vec<ProcessUsage> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, (parent, _, _)) in processes {
        if let Some(parent) = parent {
            children.entry(*parent).or_default().push(*pid);
        }
    }
    let mut out = Vec::new();
    for (kind, id, root) in roots {
        let mut stack = vec![*root];
        let mut seen: HashSet<u32> = HashSet::new();
        let mut cpu = 0f32;
        let mut memory = 0u64;
        let mut count = 0u32;
        while let Some(pid) = stack.pop() {
            if !seen.insert(pid) {
                continue;
            }
            if let Some((_, proc_cpu, proc_mem)) = processes.get(&pid) {
                cpu += *proc_cpu;
                memory += *proc_mem;
                count += 1;
            }
            if let Some(list) = children.get(&pid) {
                for child in list {
                    if !seen.contains(child) {
                        stack.push(*child);
                    }
                }
            }
        }
        out.push(ProcessUsage {
            id: id.clone(),
            kind: kind.clone(),
            pid: *root,
            cpu: (cpu * 10.0).round() / 10.0,
            memory,
            processes: count,
        });
    }
    out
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

    /// Measured CPU and memory of each session and command process tree.
    pub fn resources(
        &self,
        sessions: &[(String, u32)],
        runs: &[(String, u32)],
    ) -> ResourceSnapshot {
        let mut guard = self.sys.lock().unwrap();
        let Some(sys) = guard.as_mut() else {
            return ResourceSnapshot {
                cpu: 0,
                mem_total: 0,
                mem_used: 0,
                usage: Vec::new(),
            };
        };
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        let mut processes: HashMap<u32, (Option<u32>, f32, u64)> = HashMap::new();
        for (pid, process) in sys.processes() {
            processes.insert(
                pid.as_u32(),
                (
                    process.parent().map(|parent| parent.as_u32()),
                    process.cpu_usage(),
                    process.memory(),
                ),
            );
        }
        let mut roots = Vec::new();
        for (id, pid) in sessions {
            roots.push(("session".to_string(), id.clone(), *pid));
        }
        for (id, pid) in runs {
            roots.push(("run".to_string(), id.clone(), *pid));
        }
        let usage = aggregate_usage(&processes, &roots);
        ResourceSnapshot {
            cpu: sys.global_cpu_usage().clamp(0.0, 100.0).round() as u32,
            mem_total: sys.total_memory(),
            mem_used: sys.used_memory(),
            usage,
        }
    }
}

#[tauri::command]
pub fn sys_resources(
    sessions: tauri::State<'_, SessionManager>,
    runner: tauri::State<'_, Runner>,
    monitor: tauri::State<'_, Monitor>,
) -> ResourceSnapshot {
    monitor.resources(&sessions.pids(), &runner.pids())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn usage_aggregates_descendant_process_trees() {
        let mut processes: HashMap<u32, (Option<u32>, f32, u64)> = HashMap::new();
        processes.insert(10, (Some(1), 1.0, 100));
        processes.insert(11, (Some(10), 5.5, 200));
        processes.insert(12, (Some(11), 2.5, 300));
        processes.insert(13, (Some(10), 4.5, 50));
        processes.insert(20, (Some(1), 8.0, 400));
        let roots = vec![
            ("session".to_string(), "s1".to_string(), 10),
            ("run".to_string(), "r1".to_string(), 20),
            ("run".to_string(), "gone".to_string(), 99),
        ];
        let usage = aggregate_usage(&processes, &roots);
        assert_eq!(usage.len(), 3);
        assert_eq!(usage[0].id, "s1");
        assert_eq!(usage[0].processes, 4);
        assert_eq!(usage[0].memory, 650);
        assert!((usage[0].cpu - 13.5).abs() < 0.01);
        assert_eq!(usage[1].id, "r1");
        assert_eq!(usage[1].processes, 1);
        assert_eq!(usage[1].memory, 400);
        assert_eq!(usage[2].processes, 0);
    }
}
