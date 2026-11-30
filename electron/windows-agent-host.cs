using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

internal static class WindowsAgentHost
{
    private const uint KillOnJobClose = 0x00002000;
    private const uint StartWithStandardHandles = 0x00000100;
    private const uint CreateSuspended = 0x00000004;
    private const uint CreateNoWindow = 0x08000000;
    private const uint Synchronize = 0x00100000;
    private const uint SameAccess = 0x00000002;
    private const uint Infinite = 0xffffffff;
    private const int ExtendedLimitInformation = 9;

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessUserTime, JobUserTime;
        public uint Flags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperations, WriteOperations, OtherOperations;
        public ulong ReadBytes, WriteBytes, OtherBytes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        public uint Size;
        public IntPtr Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XChars, YChars, FillAttribute, Flags;
        public ushort ShowWindow, ReservedSize;
        public IntPtr ReservedBytes, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess,
        out IntPtr target, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string executable, StringBuilder commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string cwd,
        ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll")]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static void Require(bool condition, string operation)
    {
        if (!condition) throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }

    private static void Close(IntPtr handle)
    {
        if (handle != IntPtr.Zero) CloseHandle(handle);
    }

    private static IntPtr ChildStandardHandle(int kind)
    {
        IntPtr copy;
        var self = GetCurrentProcess();
        Require(DuplicateHandle(self, GetStdHandle(kind), self, out copy, 0, true, SameAccess),
            "Could not pass a stream to the agent");
        return copy;
    }

    private static void AppendArgument(StringBuilder command, string value)
    {
        if (command.Length > 0) command.Append(' ');
        command.Append('"');
        var slashes = 0;
        foreach (var ch in value)
        {
            if (ch == '\\') { slashes++; continue; }
            command.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes);
            command.Append(ch);
            slashes = 0;
        }
        command.Append('\\', slashes * 2);
        command.Append('"');
    }

    private static int Run(uint parentId, string[] args)
    {
        var parent = IntPtr.Zero;
        var job = IntPtr.Zero;
        var process = new ProcessInfo();
        var startup = new StartupInfo { Size = (uint)Marshal.SizeOf(typeof(StartupInfo)), Flags = StartWithStandardHandles };
        var assigned = false;
        try
        {
            parent = OpenProcess(Synchronize, false, parentId);
            Require(parent != IntPtr.Zero, "Could not monitor the appsis process");
            job = CreateJobObject(IntPtr.Zero, null);
            Require(job != IntPtr.Zero, "Could not create a process group");
            var limits = new JobLimits { Basic = new BasicLimits { Flags = KillOnJobClose } };
            Require(SetInformationJobObject(job, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(JobLimits))),
                "Could not set process group cleanup");

            var command = new StringBuilder();
            for (var i = 1; i < args.Length; i++) AppendArgument(command, args[i]);
            startup.Input = ChildStandardHandle(-10);
            startup.Output = ChildStandardHandle(-11);
            startup.Error = ChildStandardHandle(-12);
            Require(CreateProcess(args[1], command, IntPtr.Zero, IntPtr.Zero, true, CreateSuspended | CreateNoWindow,
                IntPtr.Zero, null, ref startup, out process), "Could not start the agent executable");
            assigned = AssignProcessToJobObject(job, process.Process);
            Require(assigned, "Could not attach the agent to its process group");
            Require(ResumeThread(process.Thread) != Infinite, "Could not resume the agent");

            var finished = WaitForMultipleObjects(2, new[] { process.Process, parent }, false, Infinite);
            if (finished == 1) return 1;
            Require(finished == 0, "Could not wait for the agent");
            uint exitCode;
            Require(GetExitCodeProcess(process.Process, out exitCode), "Could not read the agent exit code");
            return unchecked((int)exitCode);
        }
        finally
        {
            if (process.Process != IntPtr.Zero && !assigned) TerminateProcess(process.Process, 125);
            Close(job);
            Close(process.Thread);
            Close(process.Process);
            Close(parent);
            Close(startup.Input);
            Close(startup.Output);
            Close(startup.Error);
        }
    }

    private static int Main(string[] args)
    {
        uint parentId;
        if (args.Length < 2 || !uint.TryParse(args[0], out parentId)) return 125;
        try { return Run(parentId, args); }
        catch (Win32Exception error)
        {
            Console.Error.WriteLine("Appsis agent host: {0} (Windows error {1}).", error.Message, error.NativeErrorCode);
            return 125;
        }
    }
}
