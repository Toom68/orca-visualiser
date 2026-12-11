use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub const OUTPUT_CAP_BYTES: usize = 8 * 1024 * 1024;
const STDERR_CAP_BYTES: usize = 1024 * 1024;
pub const TIMEOUT: Duration = Duration::from_secs(8);

pub struct ProcessOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
}

struct ProcessSemaphore {
    available: Mutex<usize>,
    condvar: Condvar,
}

impl ProcessSemaphore {
    const fn new() -> Self {
        Self {
            available: Mutex::new(2),
            condvar: Condvar::new(),
        }
    }

    fn acquire(&self) -> ProcessPermit<'_> {
        let mut available = self.available.lock().expect("process semaphore poisoned");
        while *available == 0 {
            available = self
                .condvar
                .wait(available)
                .expect("process semaphore poisoned");
        }
        *available -= 1;
        ProcessPermit { semaphore: self }
    }

    fn release(&self) {
        let mut available = self.available.lock().expect("process semaphore poisoned");
        *available += 1;
        self.condvar.notify_one();
    }
}

struct ProcessPermit<'a> {
    semaphore: &'a ProcessSemaphore,
}

impl Drop for ProcessPermit<'_> {
    fn drop(&mut self) {
        self.semaphore.release();
    }
}

static PROCESS_SEMAPHORE: ProcessSemaphore = ProcessSemaphore::new();

fn configure_command(command: &mut Command) -> &mut Command {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0");

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command
}

fn append_capped(captured: &mut Vec<u8>, incoming: &[u8], remaining: usize) {
    captured.extend_from_slice(&incoming[..incoming.len().min(remaining)]);
}

fn read_capped(mut reader: impl Read + Send + 'static, cap: usize) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut captured = Vec::new();
        let mut buf = [0_u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let remaining = cap.saturating_sub(captured.len());
                    append_capped(&mut captured, &buf[..n], remaining);
                }
                Err(_) => break,
            }
        }
        captured
    })
}

fn wait_with_timeout(child: &mut Child, timeout: Duration) -> Result<Option<ExitStatus>, String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(Some(status)),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    return Ok(None);
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => return Err(format!("failed waiting for process: {error}")),
        }
    }
}

pub fn run_process(program: &Path, args: &[String]) -> Result<ProcessOutput, String> {
    run_process_with_timeout(program, args, TIMEOUT)
}

pub fn run_process_with_timeout(
    program: &Path,
    args: &[String],
    timeout: Duration,
) -> Result<ProcessOutput, String> {
    let _permit = PROCESS_SEMAPHORE.acquire();
    let mut command = Command::new(program);
    command.args(args);
    configure_command(&mut command);

    let mut child = command
        .spawn()
        .map_err(|error| format!("failed to spawn {}: {error}", program.display()))?;

    let stdout_handle = child
        .stdout
        .take()
        .map(|stdout| read_capped(stdout, OUTPUT_CAP_BYTES));
    let stderr_handle = child
        .stderr
        .take()
        .map(|stderr| read_capped(stderr, STDERR_CAP_BYTES));

    let status = wait_with_timeout(&mut child, timeout)?;
    let timed_out = status.is_none();
    if timed_out {
        let _ = child.kill();
    }
    let final_status = if timed_out {
        child
            .wait()
            .map_err(|error| format!("failed waiting after kill: {error}"))?
    } else {
        status.expect("status checked")
    };

    let stdout_bytes = stdout_handle
        .map(|handle| handle.join().unwrap_or_default())
        .unwrap_or_default();
    let stderr_bytes = stderr_handle
        .map(|handle| handle.join().unwrap_or_default())
        .unwrap_or_default();

    Ok(ProcessOutput {
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
        exit_code: final_status.code(),
        timed_out,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_capture_stays_within_cap() {
        let mut captured = Vec::new();
        append_capped(&mut captured, &[b'x'; 100], 60);
        append_capped(&mut captured, &[b'y'; 100], 0);
        assert_eq!(captured.len(), 60);
        assert!(captured.iter().all(|byte| *byte == b'x'));
    }
}
