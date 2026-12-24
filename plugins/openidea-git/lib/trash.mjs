import {execFile} from 'node:child_process'
import {lstat} from 'node:fs/promises'
import {dirname,isAbsolute,join,relative} from 'node:path'

// IFileOperation with FOFX_RECYCLEONDELETE and a per-item veto. Even when a
// drive has no usable recycle bin, never consent to a permanent shell delete.
// Paths are data on stdin, never interpolated into a command or a script.
const recycleWindows = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$batch = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Security.Cryptography;
using System.Runtime.InteropServices;

[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItem {}

[ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperation {
    // Unused slots preserve the COM vtable order.
    void Advise(); void Unadvise(); void SetOperationFlags(uint flags);
    void SetProgressMessage(); void SetProgressDialog(); void SetProperties(); void SetOwnerWindow();
    void ApplyPropertiesToItem(); void ApplyPropertiesToItems(); void RenameItem(); void RenameItems();
    void MoveItem(); void MoveItems(); void CopyItem(); void CopyItems();
    void DeleteItem(IShellItem item, IProgressSink sink);
    void DeleteItems(); void NewItem(); void PerformOperations();
    [return:MarshalAs(UnmanagedType.Bool)] bool GetAnyOperationsAborted();
}

[ComVisible(true), Guid("04B0F1A7-9490-44BC-96E1-4296A31252E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IProgressSink {
    void StartOperations(); void FinishOperations(int hr);
    void PreRenameItem(uint f,IntPtr a,IntPtr b);
    void PostRenameItem(uint f,IntPtr a,IntPtr b,int hr,IntPtr c);
    void PreMoveItem(uint f,IntPtr a,IntPtr b,IntPtr c);
    void PostMoveItem(uint f,IntPtr a,IntPtr b,IntPtr c,int hr,IntPtr d);
    void PreCopyItem(uint f,IntPtr a,IntPtr b,IntPtr c);
    void PostCopyItem(uint f,IntPtr a,IntPtr b,IntPtr c,int hr,IntPtr d);
    [PreserveSig] int PreDeleteItem(uint flags,IntPtr item);
    void PostDeleteItem(uint flags,IntPtr item,int hr,IntPtr result);
    void PreNewItem(uint f,IntPtr a,IntPtr b);
    void PostNewItem(uint f,IntPtr a,IntPtr b,IntPtr c,uint attrs,int hr,IntPtr d);
    void UpdateProgress(uint total,uint done); void ResetTimer(); void PauseTimer(); void ResumeTimer();
}

[ComVisible(true),ClassInterface(ClassInterfaceType.None)]
public class RecycleOnly : IProgressSink {
    public void StartOperations(){} public void FinishOperations(int hr){}
    public void PreRenameItem(uint f,IntPtr a,IntPtr b){}
    public void PostRenameItem(uint f,IntPtr a,IntPtr b,int hr,IntPtr c){}
    public void PreMoveItem(uint f,IntPtr a,IntPtr b,IntPtr c){}
    public void PostMoveItem(uint f,IntPtr a,IntPtr b,IntPtr c,int hr,IntPtr d){}
    public void PreCopyItem(uint f,IntPtr a,IntPtr b,IntPtr c){}
    public void PostCopyItem(uint f,IntPtr a,IntPtr b,IntPtr c,int hr,IntPtr d){}
    public void PreNewItem(uint f,IntPtr a,IntPtr b){}
    public void PostNewItem(uint f,IntPtr a,IntPtr b,IntPtr c,uint attrs,int hr,IntPtr d){}
    public void UpdateProgress(uint total,uint done){} public void ResetTimer(){} public void PauseTimer(){} public void ResumeTimer(){}

    private string path,hash;
    public int PreDeleteItem(uint flags,IntPtr item) {
        if ((flags & 0x80) == 0) return unchecked((int)0x80004004); // TSF_DELETE_RECYCLE_IF_POSSIBLE
        Validate();
        return 0;
    }
    public void PostDeleteItem(uint flags,IntPtr item,int hr,IntPtr result) { Marshal.ThrowExceptionForHR(hr); }

    [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,PreserveSig=false)]
    static extern void SHCreateItemFromParsingName(string path,IntPtr ctx,ref Guid riid,out IShellItem item);
    static readonly Guid clsid = new Guid("3AD05575-8857-4850-9277-11B85BDB8E09");
    static readonly IFileOperation operation = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(clsid));
    static RecycleOnly(){
        // Recycle, stop on error, no connected items, no recursion, no dialogs.
        operation.SetOperationFlags(0x80000 | 0x100000 | 0x2000 | 0x1000 | 0x400 | 0x10 | 4);
    }
    void Validate() {
        if ((File.GetAttributes(path) & FileAttributes.Directory) != 0) throw new IOException();
        for (var parent=path; parent!=null; parent=Path.GetDirectoryName(parent))
            if ((File.GetAttributes(parent) & FileAttributes.ReparsePoint) != 0) throw new IOException();
        using (var sha=SHA256.Create())
        using (var stream=File.OpenRead(path))
            if (BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant()!=hash) throw new IOException();
    }
    public static void Queue(string path,string hash){
        var guard = new RecycleOnly {path=path,hash=hash};
        guard.Validate();
        var id=typeof(IShellItem).GUID;
        IShellItem item;
        SHCreateItemFromParsingName(path,IntPtr.Zero,ref id,out item);
        operation.DeleteItem(item,guard);
    }
    public static void Run(){
        operation.PerformOperations();
        if (operation.GetAnyOperationsAborted()) throw new IOException();
    }
}
'@
foreach ($entry in $batch) { [RecycleOnly]::Queue($entry.path,$entry.hash) }
[RecycleOnly]::Run()
`

function execute(binary,args,input) {
  return new Promise((resolve,reject)=>{
    const child=execFile(binary,args,{cwd:dirname(binary),windowsHide:true,timeout:90000},error=>error?reject(error):resolve())
    child.stdin.on('error',()=>{})
    child.stdin.end(input)
  })
}

export async function moveToTrash(root,entries) {
  const paths=entries.map(({path})=>path)
  for (const path of paths) {
    const rel=relative(root,path)
    if (!isAbsolute(path)||!rel||isAbsolute(rel)||/^\.\.(?:[\\/]|$)/.test(rel))throw new Error('文件超出工作目录')
    if (process.platform==='win32' && (!/^[A-Za-z]:\\/.test(path)||/[. ](?:\\|$)|:/.test(path.slice(2)))) {
      throw new Error('仅支持本地磁盘上的常规文件路径')
    }
    const stat=await lstat(path)
    if (!stat.isFile()||stat.nlink!==1)throw new Error('无法回收链接或特殊文件')
  }
  try {
    if (process.platform==='win32') {
      const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
      await execute(ps,['-NoLogo','-NoProfile','-STA','-NonInteractive','-Command',recycleWindows],JSON.stringify(entries))
    } else if (process.platform==='darwin') {
      const script="ObjC.import('Foundation'); function run(args){ for (const p of args) if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(p),null,null)) throw Error('trash failed') }"
      await execute('/usr/bin/osascript',['-l','JavaScript','-e',script,...paths])
    } else if (process.platform==='linux') {
      await execute('/usr/bin/gio',['trash','--',...paths])
    } else throw new Error('unsupported')
  } catch {
    throw new Error('回收未完成，请检查文件是否变更、被占用，以及系统回收站是否可用。部分文件可能已移入回收站，请刷新确认。')
  }
  for (const path of paths) {
    try {await lstat(path)}
    catch(e){if(e.code==='ENOENT')continue;throw e}
    throw new Error('部分文件未移入回收站，请刷新确认。')
  }
}
