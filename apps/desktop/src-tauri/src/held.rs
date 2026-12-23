//! Runs one command and ends it with everything it started. Windows has no process groups, but it
//! ends a job as a whole, also what a program was only starting. The runtime holds our input, so
//! its end ends the job too.
use std::ffi::OsString;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows::Win32::System::Threading::{GetCurrentProcess, CREATE_NO_WINDOW};

const ARGUMENT: &str = "--held";

/// The command to run, when this program was started for that.
pub fn asked() -> Option<Vec<OsString>> {
    let mut words = std::env::args_os().skip(1);
    (words.next()? == ARGUMENT).then(|| words.collect())
}

fn join_job() -> windows::core::Result<HANDLE> {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: the pointer and size describe `limits`, which outlives the call. The job handle is
    // never closed by hand, so it lives as long as this process.
    unsafe {
        let job = CreateJobObjectW(None, windows::core::PCWSTR::null())?;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )?;
        AssignProcessToJobObject(job, GetCurrentProcess())?;
        Ok(job)
    }
}

/// Ends every process of the job, this one included.
fn end(job: usize, code: u32) -> ! {
    // SAFETY: the handle came from `join_job` and is still open.
    unsafe {
        let _ = TerminateJobObject(HANDLE(job as _), code);
    }
    std::process::exit(code as i32)
}

pub fn run(command: Vec<OsString>) -> ! {
    let Some((program, arguments)) = command.split_first() else {
        std::process::exit(127)
    };
    // Without the job nothing could be ended for sure, so nothing starts.
    let Ok(job) = join_job() else {
        eprintln!("Windows did not let the program be watched.");
        std::process::exit(126)
    };
    let job = job.0 as usize;
    let started = Command::new(program)
        .args(arguments)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW.0)
        .spawn();
    let Ok(mut child) = started else {
        eprintln!("The program could not be started.");
        std::process::exit(127)
    };
    std::thread::spawn(move || {
        let mut rest = [0; 256];
        while std::io::stdin().read(&mut rest).is_ok_and(|read| read > 0) {}
        end(job, 143)
    });
    let code = child.wait().ok().and_then(|status| status.code());
    end(job, code.unwrap_or(1) as u32)
}
